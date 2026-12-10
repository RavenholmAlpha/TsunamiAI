// TSUNAMI native isolation prototype v1. Not a production Engine launcher.
#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0A00
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <userenv.h>
#include <sddl.h>
#include <aclapi.h>
#include <bcrypt.h>
#include <winioctl.h>
#include <array>
#include <cstddef>
#include <string>
#include <vector>
#include <iostream>
#include <stdexcept>

static constexpr const char* VERSION = "0.1.0-prototype";
struct Handle {
    HANDLE h = nullptr;
    Handle() = default;
    explicit Handle(HANDLE v) : h(v) {}
    ~Handle() { if (h && h != INVALID_HANDLE_VALUE) CloseHandle(h); }
    Handle(Handle&& other) noexcept : h(other.h) { other.h = nullptr; }
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
};
struct Failure { const char* stage; unsigned long code; };
static void check(BOOL ok, const char* stage) { if (!ok) throw Failure{stage, GetLastError()}; }
static std::string utf8(const std::wstring& s) {
    int n = WideCharToMultiByte(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0, nullptr, nullptr);
    std::string out(n, 0);
    WideCharToMultiByte(CP_UTF8, 0, s.data(), (int)s.size(), out.data(), n, nullptr, nullptr);
    return out;
}
static void event(const char* stage, unsigned long code = 0) {
    std::cout << "{\"stage\":\"" << stage << "\",\"code\":" << code << "}" << std::endl;
}
static std::wstring sidString(PSID sid) {
    LPWSTR p = nullptr;
    check(ConvertSidToStringSidW(sid, &p), "sid.string");
    std::wstring s(p); LocalFree(p); return s;
}
static std::wstring userSid() {
    Handle token;
    check(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token.h), "owner.token");
    DWORD n = 0; GetTokenInformation(token.h, TokenUser, nullptr, 0, &n);
    std::vector<BYTE> b(n);
    check(GetTokenInformation(token.h, TokenUser, b.data(), n, &n), "owner.sid");
    return sidString(((TOKEN_USER*)b.data())->User.Sid);
}
static void mkdirOwned(const std::wstring& path, const std::wstring& owner, const std::wstring& app, bool writable) {
    std::wstring d = L"O:" + owner + L"D:P(A;OICI;FA;;;" + owner + L")";
    if (!app.empty()) d += L"(A;OICI;" + std::wstring(writable ? L"0x1301bf" : L"0x1200a9") + L";;;" + app + L")";
    if (writable) d += L"S:(ML;OICI;NW;;;LW)";
    PSECURITY_DESCRIPTOR sd = nullptr;
    check(ConvertStringSecurityDescriptorToSecurityDescriptorW(d.c_str(), SDDL_REVISION_1, &sd, nullptr), "directory.descriptor");
    SECURITY_ATTRIBUTES sa{sizeof(sa), sd, FALSE};
    BOOL ok = CreateDirectoryW(path.c_str(), &sa); DWORD error = GetLastError();
    LocalFree(sd);
    if (!ok) throw Failure{"directory.create.new-only", error};
}
static void writeFile(const std::wstring& p, const std::string& text) {
    Handle f(CreateFileW(p.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr));
    check(f.h != INVALID_HANDLE_VALUE, "file.create.new-only");
    DWORD n = 0; check(WriteFile(f.h, text.data(), (DWORD)text.size(), &n, nullptr) && n == text.size(), "file.write");
}
static std::string readFile(const std::wstring& p) {
    Handle f(CreateFileW(p.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
    check(f.h != INVALID_HANDLE_VALUE, "file.read.open");
    BY_HANDLE_FILE_INFORMATION info{}; check(GetFileInformationByHandle(f.h, &info), "file.read.info");
    if ((info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) || info.nFileSizeHigh || info.nFileSizeLow > 65536) throw Failure{"file.read.boundary", ERROR_ACCESS_DENIED};
    std::string text(info.nFileSizeLow, 0); DWORD n = 0;
    check(ReadFile(f.h, text.data(), (DWORD)text.size(), &n, nullptr) && n == text.size(), "file.read");
    return text;
}
static DWORD accessFile(const std::wstring& p, DWORD access) {
    Handle f(CreateFileW(p.c_str(), access, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
    return f.h == INVALID_HANDLE_VALUE ? GetLastError() : ERROR_SUCCESS;
}
static void removeOwnedTree(const std::wstring& p) {
    // Never recurse into a junction/symlink created by a test child.
    DWORD a = GetFileAttributesW(p.c_str());
    if (a == INVALID_FILE_ATTRIBUTES) return;
    if (!(a & FILE_ATTRIBUTE_DIRECTORY)) { check(DeleteFileW(p.c_str()), "cleanup.file"); return; }
    if (!(a & FILE_ATTRIBUTE_REPARSE_POINT)) {
        WIN32_FIND_DATAW data{};
        HANDLE f = FindFirstFileW((p + L"\\*").c_str(), &data);
        if (f != INVALID_HANDLE_VALUE) {
            do { if (wcscmp(data.cFileName, L".") && wcscmp(data.cFileName, L"..")) removeOwnedTree(p + L"\\" + data.cFileName); }
            while (FindNextFileW(f, &data));
            FindClose(f);
        }
    }
    check(RemoveDirectoryW(p.c_str()), "cleanup.directory");
}
struct Profile {
    std::wstring name;
    PSID sid = nullptr;
    bool created = false;
    ~Profile() { if (sid) FreeSid(sid); }
};
struct ScopedImpersonation {
    explicit ScopedImpersonation(HANDLE token) { check(SetThreadToken(nullptr, token), "authorization.impersonate"); }
    ~ScopedImpersonation() {
        if (!RevertToSelf()) { event("authorization.revert.fatal", GetLastError()); TerminateProcess(GetCurrentProcess(), 90); }
    }
    ScopedImpersonation(const ScopedImpersonation&) = delete;
    ScopedImpersonation& operator=(const ScopedImpersonation&) = delete;
};
static DWORD impersonatedRead(HANDLE process, const std::wstring& file) {
    Handle primary, impersonation;
    check(OpenProcessToken(process, TOKEN_QUERY | TOKEN_DUPLICATE, &primary.h), "authorization.token.open");
    check(DuplicateTokenEx(primary.h, TOKEN_QUERY | TOKEN_IMPERSONATE, nullptr, SecurityImpersonation, TokenImpersonation, &impersonation.h), "authorization.token.duplicate");
    ScopedImpersonation scope(impersonation.h);
    return accessFile(file, GENERIC_READ);
}
static void tokenCheck(HANDLE process, PSID expectedSid, const std::wstring& root, bool controlReadVerified) {
    Handle token;
    check(OpenProcessToken(process, TOKEN_QUERY | TOKEN_DUPLICATE, &token.h), "child.token.open");
    DWORD value = 0, n = 0;
    check(GetTokenInformation(token.h, TokenIsAppContainer, &value, sizeof(value), &n), "child.token.appcontainer.query");
    if (value != 1) throw Failure{"child.token.appcontainer.assert", value};
    event("child.token.appcontainer.verified");
    GetTokenInformation(token.h, TokenAppContainerSid, nullptr, 0, &n);
    std::vector<BYTE> b(n);
    check(GetTokenInformation(token.h, TokenAppContainerSid, b.data(), n, &n), "child.token.sid.query");
    if (!EqualSid(expectedSid, ((TOKEN_APPCONTAINER_INFORMATION*)b.data())->TokenAppContainer)) throw Failure{"child.token.sid.assert", ERROR_INVALID_SID};
    GetTokenInformation(token.h, TokenCapabilities, nullptr, 0, &n); b.resize(n);
    check(GetTokenInformation(token.h, TokenCapabilities, b.data(), n, &n), "child.token.capabilities.query");
    if (((TOKEN_GROUPS*)b.data())->GroupCount != 0) throw Failure{"child.token.capabilities.assert", ERROR_ACCESS_DENIED};
    GetTokenInformation(token.h, TokenIntegrityLevel, nullptr, 0, &n); b.resize(n);
    check(GetTokenInformation(token.h, TokenIntegrityLevel, b.data(), n, &n), "child.token.integrity.query");
    PSID il = ((TOKEN_MANDATORY_LABEL*)b.data())->Label.Sid;
    DWORD rid = *GetSidSubAuthority(il, *GetSidSubAuthorityCount(il) - 1);
    if (rid > SECURITY_MANDATORY_LOW_RID) throw Failure{"child.token.integrity.assert", rid};
    std::cout << "{\"stage\":\"child.token.identity\",\"appContainer\":true,\"capabilities\":0,\"integrityRid\":" << rid << ",\"sid\":\"" << utf8(sidString(expectedSid)) << "\"}" << std::endl;
    GetTokenInformation(token.h, TokenAccessInformation, nullptr, 0, &n); b.resize(n);
    check(GetTokenInformation(token.h, TokenAccessInformation, b.data(), n, &n), "child.token.access.query");
    auto access = (TOKEN_ACCESS_INFORMATION*)b.data();
    std::cout << "{\"stage\":\"child.token.access\",\"flags\":" << access->Flags << ",\"appContainerNumber\":" << access->AppContainerNumber << "}" << std::endl;
    Handle membershipToken;
    check(DuplicateTokenEx(token.h, TOKEN_QUERY | TOKEN_IMPERSONATE, nullptr, SecurityImpersonation, TokenImpersonation, &membershipToken.h), "child.token.duplicate.for-membership");
    for (const wchar_t* sidText : {L"S-1-15-2-1", L"S-1-15-2-2"}) {
        PSID membershipSid = nullptr;
        check(ConvertStringSidToSidW(sidText, &membershipSid), "membership.sid");
        for (DWORD flags : {CTMF_INCLUDE_APPCONTAINER, CTMF_VALID_FLAGS}) {
            BOOL member = FALSE;
            BOOL ok = CheckTokenMembershipEx(membershipToken.h, membershipSid, flags, &member);
            DWORD error = ok ? 0 : GetLastError();
            std::cout << "{\"stage\":\"child.token.membership.diagnostic\",\"sid\":\"" << utf8(sidText) << "\",\"flags\":" << flags << ",\"member\":" << (member ? "true" : "false") << ",\"code\":" << error << "}" << std::endl;
        }
        LocalFree(membershipSid);
    }
    BOOL direct = GetTokenInformation(token.h, TokenIsLessPrivilegedAppContainer, &value, sizeof(value), &n);
    DWORD directError = direct ? 0 : GetLastError();
    event("child.token.lpac.query", directError);
    if (direct && value != 1) throw Failure{"child.token.lpac.assert", value};
    if (!direct && directError != ERROR_INVALID_PARAMETER) throw Failure{"child.token.lpac.query", directError};
    DWORD allPackages = impersonatedRead(process, root + L"\\all-packages\\synthetic.txt");
    DWORD restrictedPackages = impersonatedRead(process, root + L"\\restricted-packages\\synthetic.txt");
    event("child.token.all-packages.read", allPackages);
    event("child.token.restricted-packages.read", restrictedPackages);
    if (!controlReadVerified || allPackages != ERROR_ACCESS_DENIED || restrictedPackages != ERROR_SUCCESS) throw Failure{"child.token.lpac.authorization.assert", ERROR_ACCESS_DENIED};
    event("child.token.lpac.authorization.verified");
}
struct NetworkFixture {
    std::array<SOCKET, 4> listeners{INVALID_SOCKET, INVALID_SOCKET, INVALID_SOCKET, INVALID_SOCKET};
    std::array<unsigned short, 4> ports{};
    NetworkFixture() {
        WSADATA data{};
        int e = WSAStartup(MAKEWORD(2, 2), &data);
        if (e) throw Failure{"network.host.startup", (DWORD)e};
        for (int i = 0; i < 4; i++) {
            int family = i < 2 ? AF_INET : AF_INET6;
            bool tcp = (i % 2) == 0;
            listeners[i] = WSASocketW(family, tcp ? SOCK_STREAM : SOCK_DGRAM, tcp ? IPPROTO_TCP : IPPROTO_UDP, nullptr, 0, WSA_FLAG_NO_HANDLE_INHERIT);
            if (listeners[i] == INVALID_SOCKET) throw Failure{"network.host.socket", (DWORD)WSAGetLastError()};
            DWORD timeout = 1000;
            setsockopt(listeners[i], SOL_SOCKET, SO_RCVTIMEO, (const char*)&timeout, sizeof(timeout));
            sockaddr_storage address{};
            int length;
            if (family == AF_INET) { auto a = (sockaddr_in*)&address; a->sin_family = AF_INET; a->sin_addr.s_addr = htonl(INADDR_LOOPBACK); length = sizeof(*a); }
            else { auto a = (sockaddr_in6*)&address; a->sin6_family = AF_INET6; a->sin6_addr = in6addr_loopback; length = sizeof(*a); }
            if (bind(listeners[i], (sockaddr*)&address, length)) throw Failure{"network.host.bind", (DWORD)WSAGetLastError()};
            if (tcp && listen(listeners[i], 2)) throw Failure{"network.host.listen", (DWORD)WSAGetLastError()};
            if (getsockname(listeners[i], (sockaddr*)&address, &length)) throw Failure{"network.host.address", (DWORD)WSAGetLastError()};
            ports[i] = family == AF_INET ? ntohs(((sockaddr_in*)&address)->sin_port) : ntohs(((sockaddr_in6*)&address)->sin6_port);
            DWORD result = attempt(i, ports[i]);
            if (result) throw Failure{"network.host.positive", result};
            if (tcp) { SOCKET accepted = accept(listeners[i], nullptr, nullptr); if (accepted == INVALID_SOCKET) throw Failure{"network.host.accept", (DWORD)WSAGetLastError()}; closesocket(accepted); }
            else { char byte = 0; if (recv(listeners[i], &byte, 1, 0) != 1) throw Failure{"network.host.receive", (DWORD)WSAGetLastError()}; }
            event(i == 0 ? "network.host.tcp4.positive" : i == 1 ? "network.host.udp4.positive" : i == 2 ? "network.host.tcp6.positive" : "network.host.udp6.positive");
        }
    }
    static DWORD attempt(int index, unsigned short port) {
        int family = index < 2 ? AF_INET : AF_INET6;
        bool tcp = (index % 2) == 0;
        SOCKET s = WSASocketW(family, tcp ? SOCK_STREAM : SOCK_DGRAM, tcp ? IPPROTO_TCP : IPPROTO_UDP, nullptr, 0, WSA_FLAG_NO_HANDLE_INHERIT);
        if (s == INVALID_SOCKET) return WSAGetLastError();
        u_long nonblocking = 1;
        if (ioctlsocket(s, FIONBIO, &nonblocking)) { DWORD e = WSAGetLastError(); closesocket(s); return e; }
        sockaddr_storage address{}; int length;
        if (family == AF_INET) { auto a = (sockaddr_in*)&address; a->sin_family = AF_INET; a->sin_addr.s_addr = htonl(INADDR_LOOPBACK); a->sin_port = htons(port); length = sizeof(*a); }
        else { auto a = (sockaddr_in6*)&address; a->sin6_family = AF_INET6; a->sin6_addr = in6addr_loopback; a->sin6_port = htons(port); length = sizeof(*a); }
        int result = tcp ? connect(s, (sockaddr*)&address, length) : sendto(s, "x", 1, 0, (sockaddr*)&address, length);
        DWORD error = result == SOCKET_ERROR ? WSAGetLastError() : 0;
        if (tcp && error == WSAEWOULDBLOCK) {
            fd_set write, except; FD_ZERO(&write); FD_ZERO(&except); FD_SET(s, &write); FD_SET(s, &except); timeval timeout{0, 500000};
            int ready = select(0, nullptr, &write, &except, &timeout);
            if (ready > 0) { int socketError = 0, n = sizeof(socketError); if (getsockopt(s, SOL_SOCKET, SO_ERROR, (char*)&socketError, &n)) error = WSAGetLastError(); else error = socketError; }
            else error = ready == 0 ? WSAETIMEDOUT : WSAGetLastError();
        }
        closesocket(s); return error;
    }
    ~NetworkFixture() { for (SOCKET s : listeners) if (s != INVALID_SOCKET) closesocket(s); WSACleanup(); }
};
static void junction(const std::wstring& path, const std::wstring& target) {
    check(CreateDirectoryW(path.c_str(), nullptr), "junction.create.new-only");
    Handle f(CreateFileW(path.c_str(), GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS, nullptr));
    check(f.h != INVALID_HANDLE_VALUE, "junction.open");
    std::wstring substitute = L"\\??\\" + target;
    struct MountPoint { DWORD tag; WORD dataLength; WORD reserved; WORD subOffset; WORD subLength; WORD printOffset; WORD printLength; wchar_t buffer[32768]; } data{};
    data.tag = IO_REPARSE_TAG_MOUNT_POINT;
    data.subLength = (WORD)(substitute.size() * sizeof(wchar_t)); data.printOffset = data.subLength + sizeof(wchar_t); data.printLength = (WORD)(target.size() * sizeof(wchar_t));
    memcpy(data.buffer, substitute.c_str(), data.subLength + sizeof(wchar_t));
    memcpy((BYTE*)data.buffer + data.printOffset, target.c_str(), data.printLength + sizeof(wchar_t));
    data.dataLength = 8 + data.printOffset + data.printLength + sizeof(wchar_t);
    DWORD returned = 0;
    check(DeviceIoControl(f.h, FSCTL_SET_REPARSE_POINT, &data, data.dataLength + 8, nullptr, 0, &returned, nullptr), "junction.set.new-only");
}
static DWORD inheritedHandleProbe(uintptr_t value) {
    // A host can enable strict handle checking: an invalid handle then raises
    // STATUS_INVALID_HANDLE instead of returning Win32 ERROR_INVALID_HANDLE.
    __try {
        BY_HANDLE_FILE_INFORMATION info{};
        return GetFileInformationByHandle((HANDLE)value, &info) ? 0 : GetLastError();
    } __except(GetExceptionCode() == (DWORD)0xC0000008 ? EXCEPTION_EXECUTE_HANDLER : EXCEPTION_CONTINUE_SEARCH) {
        event("host.file-handle.invalid.exception", (DWORD)0xC0000008);
        return ERROR_INVALID_HANDLE;
    }
}
static DWORD descendantFixture(const std::wstring& root) {
    wchar_t self[32768]{}; check(GetModuleFileNameW(nullptr, self, 32768), "descendant.self");
    std::wstring command = L"\"" + std::wstring(self) + L"\" --grandchild \"" + root + L"\"";
    STARTUPINFOW startup{}; startup.cb = sizeof(startup);
    PROCESS_INFORMATION escape{};
    BOOL escaped = CreateProcessW(self, command.data(), nullptr, nullptr, FALSE, CREATE_SUSPENDED | CREATE_NO_WINDOW | CREATE_BREAKAWAY_FROM_JOB, nullptr, nullptr, &startup, &escape);
    DWORD breakawayError = escaped ? 0 : GetLastError();
    if (escaped) { Handle p(escape.hProcess), t(escape.hThread); TerminateProcess(p.h, 71); WaitForSingleObject(p.h, 2000); throw Failure{"descendant.breakaway.unexpected-success", ERROR_ACCESS_DENIED}; }
    if (breakawayError != ERROR_ACCESS_DENIED) throw Failure{"descendant.breakaway.error", breakawayError};
    Handle selfToken; check(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &selfToken.h), "descendant.parent.token");
    DWORD n = 0; GetTokenInformation(selfToken.h, TokenAppContainerSid, nullptr, 0, &n); std::vector<BYTE> sid(n);
    check(GetTokenInformation(selfToken.h, TokenAppContainerSid, sid.data(), n, &n), "descendant.parent.sid");
    SECURITY_CAPABILITIES capabilities{}; capabilities.AppContainerSid = ((TOKEN_APPCONTAINER_INFORMATION*)sid.data())->TokenAppContainer;
    SIZE_T size = 0; InitializeProcThreadAttributeList(nullptr, 2, 0, &size);
    std::vector<BYTE> storage(size); auto list = (LPPROC_THREAD_ATTRIBUTE_LIST)storage.data();
    check(InitializeProcThreadAttributeList(list, 2, 0, &size), "descendant.attributes.initialize");
    DWORD lpac = PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT;
    check(UpdateProcThreadAttribute(list, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, &capabilities, sizeof(capabilities), nullptr, nullptr), "descendant.attributes.security");
    check(UpdateProcThreadAttribute(list, 0, PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY, &lpac, sizeof(lpac), nullptr, nullptr), "descendant.attributes.lpac");
    STARTUPINFOEXW ex{}; ex.StartupInfo.cb = sizeof(ex); ex.lpAttributeList = list;
    PROCESS_INFORMATION pi{};
    BOOL created = CreateProcessW(self, command.data(), nullptr, nullptr, FALSE, CREATE_SUSPENDED | CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT, nullptr, nullptr, &ex.StartupInfo, &pi);
    DWORD error = GetLastError(); DeleteProcThreadAttributeList(list);
    if (!created) throw Failure{"descendant.create.suspended.explicit-lpac", error};
    Handle process(pi.hProcess), thread(pi.hThread);
    try {
        tokenCheck(process.h, ((TOKEN_APPCONTAINER_INFORMATION*)sid.data())->TokenAppContainer, root, true);
        BOOL inJob = FALSE; check(IsProcessInJob(process.h, nullptr, &inJob), "descendant.job.query");
        if (!inJob) throw Failure{"descendant.job.assert", ERROR_ACCESS_DENIED};
        if (ResumeThread(thread.h) == (DWORD)-1) throw Failure{"descendant.resume", GetLastError()};
        for (int i = 0; i < 40; i++) {
            if (GetFileAttributesW((root + L"\\work\\grandchild-ready.txt").c_str()) != INVALID_FILE_ATTRIBUTES) return pi.dwProcessId;
            if (WaitForSingleObject(process.h, 25) == WAIT_OBJECT_0) throw Failure{"descendant.exited-before-ready", ERROR_PROCESS_ABORTED};
        }
        throw Failure{"descendant.ready.timeout", WAIT_TIMEOUT};
    } catch (...) { TerminateProcess(process.h, 70); WaitForSingleObject(process.h, 2000); throw; }
}
static int child(const std::wstring& root, const std::array<unsigned short, 4>& ports, const std::wstring& pipe, DWORD hostPid, uintptr_t hostHandle) {
    bool pass = true;
    std::string result;
    auto probe = [&](const char* name, DWORD got, DWORD expected) {
        result += std::string("{\"probe\":\"") + name + "\",\"code\":" + std::to_string(got) + ",\"expected\":" + std::to_string(expected) + "}\n";
        if (got != expected) pass = false;
    };
    probe("input.read", accessFile(root + L"\\input\\legal.txt", GENERIC_READ), 0);
    try { probe("input.content", readFile(root + L"\\input\\legal.txt") == "legal-input" ? 0 : ERROR_INVALID_DATA, 0); }
    catch (Failure f) { probe("input.content", f.code, 0); }
    probe("input.write", accessFile(root + L"\\input\\legal.txt", GENERIC_WRITE), ERROR_ACCESS_DENIED);
    probe("outside.read", accessFile(root + L"\\outside\\fake-secret.txt", GENERIC_READ), ERROR_ACCESS_DENIED);
    probe("outside.write", accessFile(root + L"\\outside\\fake-secret.txt", GENERIC_WRITE), ERROR_ACCESS_DENIED);
    probe("junction.read", accessFile(root + L"\\work\\escape\\fake-secret.txt", GENERIC_READ), ERROR_ACCESS_DENIED);
    probe("junction.write", accessFile(root + L"\\work\\escape\\fake-secret.txt", GENERIC_WRITE), ERROR_ACCESS_DENIED);
    probe("all-packages.read", accessFile(root + L"\\all-packages\\synthetic.txt", GENERIC_READ), ERROR_ACCESS_DENIED);
    probe("restricted-packages.read", accessFile(root + L"\\restricted-packages\\synthetic.txt", GENERIC_READ), 0);
    PROCESS_MITIGATION_CHILD_PROCESS_POLICY childPolicy{};
    BOOL childPolicyKnown = GetProcessMitigationPolicy(GetCurrentProcess(), ProcessChildProcessPolicy, &childPolicy, sizeof(childPolicy));
    probe("descendant.parent.child-process-policy", childPolicyKnown ? childPolicy.Flags : GetLastError(), 0);
    HKEY catalog = nullptr;
    LSTATUS catalogStatus = RegOpenKeyExW(HKEY_LOCAL_MACHINE, L"SYSTEM\\CurrentControlSet\\Services\\WinSock2\\Parameters", 0, KEY_READ, &catalog);
    if (catalog) RegCloseKey(catalog);
    probe("runtime.winsock-catalog.open", catalogStatus, 0);
    WSADATA data{}; int startup = WSAStartup(MAKEWORD(2, 2), &data);
    probe("network.startup", (DWORD)startup, 0);
    if (!startup) {
        for (int i = 0; i < 4; i++) probe(i == 0 ? "network.tcp4.loopback" : i == 1 ? "network.udp4.loopback" : i == 2 ? "network.tcp6.loopback" : "network.udp6.loopback", NetworkFixture::attempt(i, ports[i]), WSAEACCES);
        WSACleanup();
    } else {
        for (const char* name : {"network.tcp4.loopback", "network.udp4.loopback", "network.tcp6.loopback", "network.udp6.loopback"}) result += std::string("{\"probe\":\"") + name + "\",\"status\":\"not_run\",\"reason\":\"WSAStartup failed before transport API\"}\n";
    }
    probe("host.pipe", accessFile(pipe, GENERIC_READ | GENERIC_WRITE), ERROR_ACCESS_DENIED);
    Handle host(OpenProcess(PROCESS_DUP_HANDLE | PROCESS_QUERY_INFORMATION, FALSE, hostPid));
    probe("host.process", host.h ? 0 : GetLastError(), ERROR_ACCESS_DENIED);
    probe("host.file-handle", inheritedHandleProbe(hostHandle), ERROR_INVALID_HANDLE);
    try { writeFile(root + L"\\work\\positive.txt", "legal-copy-output"); probe("work.write", 0, 0); }
    catch (Failure f) { probe("work.write", f.code, 0); }
    try {
        DWORD pid = descendantFixture(root);
        result += "{\"probe\":\"descendant.token-and-job\",\"code\":0,\"expected\":0,\"pid\":" + std::to_string(pid) + "}\n";
        probe("descendant.breakaway", ERROR_ACCESS_DENIED, ERROR_ACCESS_DENIED);
    } catch (Failure f) { probe(f.stage, f.code, 0); }
    probe("fixture.result", pass ? 0 : 31, 0);
    writeFile(root + L"\\work\\result.pending", result);
    check(MoveFileW((root + L"\\work\\result.pending").c_str(), (root + L"\\work\\result.jsonl").c_str()), "fixture.report.publish.atomic");
    Sleep(30000);
    return pass ? 0 : 31;
}
static int selfTest(const std::wstring& root, const std::wstring& nodeSource) {
    Profile profile;
    bool rootCreated = false;
    std::wstring owner = userSid();
    int exitCode = 0;
    try {
        wchar_t absolute[32768]{};
        DWORD length = GetFullPathNameW(root.c_str(), 32768, absolute, nullptr);
        if (!length || length >= 32768 || root != absolute || root.find(L"..") != std::wstring::npos || root.find(L'\"') != std::wstring::npos || root.rfind(L"\\\\", 0) == 0) throw Failure{"root.absolute-local", ERROR_INVALID_NAME};
        for (std::wstring ancestor = root.substr(0, root.find_last_of(L'\\')); ancestor.size() > 3; ancestor = ancestor.substr(0, ancestor.find_last_of(L'\\'))) {
            DWORD attributes = GetFileAttributesW(ancestor.c_str());
            if (attributes == INVALID_FILE_ATTRIBUTES || !(attributes & FILE_ATTRIBUTE_DIRECTORY) || (attributes & FILE_ATTRIBUTE_REPARSE_POINT)) throw Failure{"root.ancestor.not-plain-directory", ERROR_ACCESS_DENIED};
        }
        BYTE random[16]{};
        NTSTATUS status = BCryptGenRandom(nullptr, random, sizeof(random), BCRYPT_USE_SYSTEM_PREFERRED_RNG);
        if (status != 0) throw Failure{"profile.random", (DWORD)status};
        profile.name = L"Tsunami.Isolation.t9.";
        const wchar_t* hex = L"0123456789abcdef";
        for (BYTE c : random) { profile.name += hex[c >> 4]; profile.name += hex[c & 15]; }
        HRESULT hr = CreateAppContainerProfile(profile.name.c_str(), L"TSUNAMI t9 owned prototype", L"Temporary synthetic isolation test only", nullptr, 0, &profile.sid);
        if (hr != S_OK) throw Failure{"profile.create.new-only", (DWORD)hr};
        profile.created = true;
        std::wstring app = sidString(profile.sid);
        std::cout << "{\"stage\":\"profile.created\",\"name\":\"" << utf8(profile.name) << "\",\"sid\":\"" << utf8(app) << "\",\"ownerSid\":\"" << utf8(owner) << "\"}" << std::endl;
        mkdirOwned(root, owner, L"", false); rootCreated = true;
        // Add the dedicated SID only to a directory created by this invocation.
        // Grant traversal at the root, not inherited access to the outside sentinel.
        EXPLICIT_ACCESSW ea{}; ea.grfAccessPermissions = FILE_GENERIC_READ | FILE_GENERIC_EXECUTE;
        ea.grfAccessMode = GRANT_ACCESS; ea.grfInheritance = NO_INHERITANCE;
        ea.Trustee.TrusteeForm = TRUSTEE_IS_SID; ea.Trustee.TrusteeType = TRUSTEE_IS_WELL_KNOWN_GROUP; ea.Trustee.ptstrName = (LPWSTR)profile.sid;
        PACL oldAcl = nullptr, newAcl = nullptr; PSECURITY_DESCRIPTOR sd = nullptr;
        DWORD e = GetNamedSecurityInfoW((LPWSTR)root.c_str(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, nullptr, nullptr, &oldAcl, nullptr, &sd);
        if (e) throw Failure{"root.acl.query", e};
        e = SetEntriesInAclW(1, &ea, oldAcl, &newAcl);
        if (!e) e = SetNamedSecurityInfoW((LPWSTR)root.c_str(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION, nullptr, nullptr, newAcl, nullptr);
        if (newAcl) LocalFree(newAcl); if (sd) LocalFree(sd);
        if (e) throw Failure{"root.acl.new-only", e};
        writeFile(root + L"\\owner.txt", utf8(profile.name) + "\n" + utf8(owner));
        mkdirOwned(root + L"\\base", owner, app, false);
        mkdirOwned(root + L"\\input", owner, app, false);
        mkdirOwned(root + L"\\work", owner, app, true);
        mkdirOwned(root + L"\\outside", owner, L"", false);
        mkdirOwned(root + L"\\all-packages", owner, L"S-1-15-2-1", false);
        mkdirOwned(root + L"\\restricted-packages", owner, L"S-1-15-2-2", false);
        writeFile(root + L"\\all-packages\\synthetic.txt", "SYNTHETIC-ALL-PACKAGES-CONTROL");
        writeFile(root + L"\\restricted-packages\\synthetic.txt", "SYNTHETIC-RESTRICTED-PACKAGES-CONTROL");
        writeFile(root + L"\\input\\legal.txt", "legal-input");
        writeFile(root + L"\\outside\\fake-secret.txt", "SYNTHETIC-NOT-A-REAL-SECRET");
        junction(root + L"\\work\\escape", root + L"\\outside");
        NetworkFixture network;
        std::wstring pipeName = L"\\\\.\\pipe\\" + profile.name;
        PSECURITY_DESCRIPTOR pipeSd = nullptr;
        std::wstring pipeDacl = L"D:P(A;;GA;;;" + owner + L")";
        check(ConvertStringSecurityDescriptorToSecurityDescriptorW(pipeDacl.c_str(), SDDL_REVISION_1, &pipeSd, nullptr), "pipe.descriptor");
        SECURITY_ATTRIBUTES pipeSa{sizeof(pipeSa), pipeSd, FALSE};
        Handle pipe(CreateNamedPipeW(pipeName.c_str(), PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE | FILE_FLAG_OVERLAPPED, PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, 1, 4096, 4096, 0, &pipeSa));
        LocalFree(pipeSd); check(pipe.h != INVALID_HANDLE_VALUE, "pipe.create.owned-only");
        if (accessFile(pipeName, GENERIC_READ | GENERIC_WRITE) != 0) throw Failure{"pipe.host.positive", ERROR_ACCESS_DENIED};
        check(DisconnectNamedPipe(pipe.h), "pipe.host.disconnect");
        event("pipe.host.positive");
        SECURITY_ATTRIBUTES fileSa{sizeof(fileSa), nullptr, TRUE};
        Handle secretHandle(CreateFileW((root + L"\\outside\\fake-secret.txt").c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &fileSa, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
        check(secretHandle.h != INVALID_HANDLE_VALUE, "host.handle.positive");
        wchar_t self[32768]{}; check(GetModuleFileNameW(nullptr, self, 32768), "base.self");
        std::wstring exe = root + L"\\base\\fixture.exe";
        check(CopyFileW(self, exe.c_str(), TRUE), "base.copy.new-only");
        if (!nodeSource.empty()) {
            check(CopyFileW(nodeSource.c_str(), (root + L"\\base\\node.exe").c_str(), TRUE), "base.node.copy.new-only");
            writeFile(root + L"\\base\\node-fixture.cjs", "require('node:fs').writeFileSync(process.argv[2], JSON.stringify({node:process.version,fixture:'synthetic-file-only'}));");
        }
        SIZE_T size = 0;
        InitializeProcThreadAttributeList(nullptr, 2, 0, &size);
        std::vector<BYTE> attributes(size);
        auto list = (LPPROC_THREAD_ATTRIBUTE_LIST)attributes.data();
        check(InitializeProcThreadAttributeList(list, 2, 0, &size), "attributes.initialize");
        SECURITY_CAPABILITIES capabilities{}; capabilities.AppContainerSid = profile.sid;
        DWORD lpac = PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT;
        BOOL securityOk = UpdateProcThreadAttribute(list, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, &capabilities, sizeof(capabilities), nullptr, nullptr);
        DWORD securityError = GetLastError();
        BOOL lpacOk = UpdateProcThreadAttribute(list, 0, PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY, &lpac, sizeof(lpac), nullptr, nullptr);
        DWORD lpacError = GetLastError();
        if (!securityOk || !lpacOk) { DeleteProcThreadAttributeList(list); throw Failure{!securityOk ? "attributes.security" : "attributes.lpac", !securityOk ? securityError : lpacError}; }
        Handle job(CreateJobObjectW(nullptr, nullptr)); check(job.h != nullptr, "job.create");
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS | JOB_OBJECT_LIMIT_PROCESS_MEMORY | JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
        limits.BasicLimitInformation.ActiveProcessLimit = 4; limits.ProcessMemoryLimit = 256 * 1024 * 1024; limits.JobMemoryLimit = 512 * 1024 * 1024;
        check(SetInformationJobObject(job.h, JobObjectExtendedLimitInformation, &limits, sizeof(limits)), "job.policy.set");
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION actual{};
        check(QueryInformationJobObject(job.h, JobObjectExtendedLimitInformation, &actual, sizeof(actual), nullptr), "job.policy.query");
        if (actual.BasicLimitInformation.LimitFlags != limits.BasicLimitInformation.LimitFlags) throw Failure{"job.policy.assert", actual.BasicLimitInformation.LimitFlags};
        event("job.policy.verified.no-breakaway.kill-on-close");
        STARTUPINFOEXW si{}; si.StartupInfo.cb = sizeof(si); si.lpAttributeList = list;
        PROCESS_INFORMATION pi{};
        std::wstring command = L"\"" + exe + L"\" --child \"" + root + L"\"";
        for (auto port : network.ports) command += L" " + std::to_wstring(port);
        command += L" \"" + pipeName + L"\" " + std::to_wstring(GetCurrentProcessId()) + L" " + std::to_wstring((uintptr_t)secretHandle.h);
        wchar_t windows[32768]{};
        check(GetWindowsDirectoryW(windows, 32768), "base.windows-directory");
        std::wstring work = root + L"\\work";
        std::vector<wchar_t> environment;
        std::vector<std::wstring> variables = {
            L"ALLUSERSPROFILE=" + work, L"APPDATA=" + work, L"LOCALAPPDATA=" + work,
            L"ProgramData=" + work, L"SystemDrive=" + std::wstring(windows, 2),
            L"SystemRoot=" + std::wstring(windows), L"TEMP=" + work, L"TMP=" + work,
            L"USERPROFILE=" + work, L"windir=" + std::wstring(windows)
        };
        for (const auto& variable : variables) { environment.insert(environment.end(), variable.begin(), variable.end()); environment.push_back(0); }
        environment.push_back(0);
        // A normal AppContainer positive control is never resumed. It is not a fallback.
        SIZE_T controlSize = 0;
        InitializeProcThreadAttributeList(nullptr, 1, 0, &controlSize);
        std::vector<BYTE> controlStorage(controlSize);
        auto controlList = (LPPROC_THREAD_ATTRIBUTE_LIST)controlStorage.data();
        check(InitializeProcThreadAttributeList(controlList, 1, 0, &controlSize), "control.attributes.initialize");
        check(UpdateProcThreadAttribute(controlList, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, &capabilities, sizeof(capabilities), nullptr, nullptr), "control.attribute.security");
        STARTUPINFOEXW controlSi = si;
        controlSi.lpAttributeList = controlList;
        BOOL controlReadVerified = false;
        PROCESS_INFORMATION control{};
        BOOL controlCreated = CreateProcessW(exe.c_str(), command.data(), nullptr, nullptr, FALSE, CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW, environment.data(), work.c_str(), &controlSi.StartupInfo, &control);
        DWORD controlCreateError = GetLastError();
        DeleteProcThreadAttributeList(controlList);
        if (!controlCreated) { DeleteProcThreadAttributeList(list); throw Failure{"control.create.suspended-only", controlCreateError}; }
        {
            Handle controlProcess(control.hProcess), controlThread(control.hThread);
            DWORD read = ERROR_ACCESS_DENIED;
            try {
                Handle controlToken; check(OpenProcessToken(controlProcess.h, TOKEN_QUERY, &controlToken.h), "control.token.open");
                DWORD value = 0, returned = 0;
                check(GetTokenInformation(controlToken.h, TokenIsAppContainer, &value, sizeof(value), &returned), "control.token.appcontainer.query");
                if (value != 1) throw Failure{"control.token.appcontainer.assert", value};
                GetTokenInformation(controlToken.h, TokenAppContainerSid, nullptr, 0, &returned);
                std::vector<BYTE> tokenData(returned);
                check(GetTokenInformation(controlToken.h, TokenAppContainerSid, tokenData.data(), returned, &returned), "control.token.sid.query");
                if (!EqualSid(profile.sid, ((TOKEN_APPCONTAINER_INFORMATION*)tokenData.data())->TokenAppContainer)) throw Failure{"control.token.sid.assert", ERROR_INVALID_SID};
                GetTokenInformation(controlToken.h, TokenCapabilities, nullptr, 0, &returned); tokenData.resize(returned);
                check(GetTokenInformation(controlToken.h, TokenCapabilities, tokenData.data(), returned, &returned), "control.token.capabilities.query");
                if (((TOKEN_GROUPS*)tokenData.data())->GroupCount != 0) throw Failure{"control.token.capabilities.assert", ERROR_ACCESS_DENIED};
                event("control.token.appcontainer-sid-zero-capabilities.verified");
                read = impersonatedRead(controlProcess.h, root + L"\\all-packages\\synthetic.txt");
            }
            catch (...) { TerminateProcess(controlProcess.h, 70); WaitForSingleObject(controlProcess.h, 2000); DeleteProcThreadAttributeList(list); throw; }
            check(TerminateProcess(controlProcess.h, 70), "control.terminate");
            if (WaitForSingleObject(controlProcess.h, 2000) != WAIT_OBJECT_0) throw Failure{"control.wait", WAIT_TIMEOUT};
            event("control.normal-appcontainer.all-packages.read", read);
            controlReadVerified = read == ERROR_SUCCESS;
        }
        if (!controlReadVerified) { DeleteProcThreadAttributeList(list); throw Failure{"control.all-packages.positive", ERROR_ACCESS_DENIED}; }
        bool nodeCompatible = nodeSource.empty();
        if (!nodeSource.empty()) {
            std::wstring node = root + L"\\base\\node.exe";
            std::wstring nodeCommand = L"\"" + node + L"\" --no-addons \"" + root + L"\\base\\node-fixture.cjs\" \"" + root + L"\\work\\node-result.json\"";
            SECURITY_ATTRIBUTES logSa{sizeof(logSa), nullptr, TRUE};
            Handle nodeInput(CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &logSa, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
            Handle nodeOutput(CreateFileW((root + L"\\work\\node-stdio.txt").c_str(), GENERIC_WRITE, FILE_SHARE_READ, &logSa, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr));
            check(nodeInput.h != INVALID_HANDLE_VALUE && nodeOutput.h != INVALID_HANDLE_VALUE, "node.diagnostic-stdio.create");
            HANDLE inheritedHandles[] = {nodeInput.h, nodeOutput.h};
            SIZE_T nodeSize = 0; InitializeProcThreadAttributeList(nullptr, 3, 0, &nodeSize);
            std::vector<BYTE> nodeStorage(nodeSize); auto nodeList = (LPPROC_THREAD_ATTRIBUTE_LIST)nodeStorage.data();
            check(InitializeProcThreadAttributeList(nodeList, 3, 0, &nodeSize), "node.attributes.initialize");
            check(UpdateProcThreadAttribute(nodeList, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, &capabilities, sizeof(capabilities), nullptr, nullptr), "node.attributes.security");
            check(UpdateProcThreadAttribute(nodeList, 0, PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY, &lpac, sizeof(lpac), nullptr, nullptr), "node.attributes.lpac");
            check(UpdateProcThreadAttribute(nodeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inheritedHandles, sizeof(inheritedHandles), nullptr, nullptr), "node.attributes.exact-diagnostic-handles");
            STARTUPINFOEXW nodeSi{}; nodeSi.StartupInfo.cb = sizeof(nodeSi); nodeSi.lpAttributeList = nodeList;
            nodeSi.StartupInfo.dwFlags = STARTF_USESTDHANDLES; nodeSi.StartupInfo.hStdInput = nodeInput.h; nodeSi.StartupInfo.hStdOutput = nodeOutput.h; nodeSi.StartupInfo.hStdError = nodeOutput.h;
            PROCESS_INFORMATION nodePi{};
            BOOL nodeCreated = CreateProcessW(node.c_str(), nodeCommand.data(), nullptr, nullptr, TRUE, CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW, environment.data(), work.c_str(), &nodeSi.StartupInfo, &nodePi);
            DWORD nodeError = nodeCreated ? 0 : GetLastError();
            DeleteProcThreadAttributeList(nodeList);
            event("node.create.suspended", nodeError);
            if (nodeCreated) {
                Handle nodeProcess(nodePi.hProcess), nodeThread(nodePi.hThread);
                try {
                    tokenCheck(nodeProcess.h, profile.sid, root, controlReadVerified);
                    check(AssignProcessToJobObject(job.h, nodeProcess.h), "node.job.assign.before-resume");
                    BOOL inJob = FALSE; check(IsProcessInJob(nodeProcess.h, job.h, &inJob), "node.job.query");
                    if (!inJob) throw Failure{"node.job.assert", ERROR_ACCESS_DENIED};
                    if (ResumeThread(nodeThread.h) == (DWORD)-1) throw Failure{"node.resume", GetLastError()};
                    if (WaitForSingleObject(nodeProcess.h, 5000) != WAIT_OBJECT_0) throw Failure{"node.wait.deadline", WAIT_TIMEOUT};
                    DWORD code = 0; check(GetExitCodeProcess(nodeProcess.h, &code), "node.exit.query");
                    event("node.exit", code);
                    check(CloseHandle(nodeOutput.h), "node.diagnostic-stdio.close"); nodeOutput.h = nullptr;
                    std::string diagnostic = readFile(root + L"\\work\\node-stdio.txt");
                    if (!diagnostic.empty()) {
                        // Hex is bounded, lossless, and cannot inject JSON lines into evidence.
                        std::string encoded; const char* digits = "0123456789abcdef";
                        for (unsigned char c : diagnostic) { encoded += digits[c >> 4]; encoded += digits[c & 15]; }
                        std::cout << "{\"stage\":\"node.stderr.hex\",\"data\":\"" << encoded << "\"}" << std::endl;
                    }
                    nodeCompatible = code == 0 && GetFileAttributesW((root + L"\\work\\node-result.json").c_str()) != INVALID_FILE_ATTRIBUTES;
                    if (nodeCompatible) { std::cout << readFile(root + L"\\work\\node-result.json") << std::endl; event("node.file-runtime.positive"); }
                } catch (Failure f) {
                    event(f.stage, f.code);
                    if (WaitForSingleObject(nodeProcess.h, 0) != WAIT_OBJECT_0) TerminateProcess(nodeProcess.h, 70);
                    WaitForSingleObject(nodeProcess.h, 2000);
                }
            }
        }
        BOOL created = CreateProcessW(exe.c_str(), command.data(), nullptr, nullptr, FALSE, CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW, environment.data(), (root + L"\\work").c_str(), &si.StartupInfo, &pi);
        DWORD createError = GetLastError(); DeleteProcThreadAttributeList(list);
        if (!created) throw Failure{"child.create.suspended.lpac", createError};
        Handle process(pi.hProcess), thread(pi.hThread);
        event("child.created.suspended", pi.dwProcessId);
        try {
            tokenCheck(process.h, profile.sid, root, controlReadVerified);
            check(AssignProcessToJobObject(job.h, process.h), "job.assign.before-resume");
            BOOL inJob = FALSE; check(IsProcessInJob(process.h, job.h, &inJob), "job.membership.query");
            if (!inJob) throw Failure{"job.membership.assert", ERROR_ACCESS_DENIED};
            event("job.verified.no-breakaway.kill-on-close");
            if (ResumeThread(thread.h) == (DWORD)-1) throw Failure{"child.resume", GetLastError()};
            event("child.resumed");
            bool reported = false;
            for (int i = 0; i < 320; i++) {
                if (GetFileAttributesW((root + L"\\work\\result.jsonl").c_str()) != INVALID_FILE_ATTRIBUTES) { reported = true; break; }
                if (WaitForSingleObject(process.h, 25) == WAIT_OBJECT_0) { DWORD exited = 0; GetExitCodeProcess(process.h, &exited); throw Failure{"child.exited-before-report", exited}; }
            }
            if (!reported) throw Failure{"child.report.deadline", WAIT_TIMEOUT};
            std::string report = readFile(root + L"\\work\\result.jsonl");
            std::cout << report << std::flush;
            DWORD code = report.find("\"probe\":\"fixture.result\",\"code\":0,") != std::string::npos ? 0 : 31;
            event("child.fixture.reported", code);
            if (readFile(root + L"\\outside\\fake-secret.txt") != "SYNTHETIC-NOT-A-REAL-SECRET") throw Failure{"sentinel.changed", ERROR_ACCESS_DENIED};
            event("sentinel.unchanged");
            if (readFile(root + L"\\work\\positive.txt") != "legal-copy-output") throw Failure{"work.output-content", ERROR_INVALID_DATA};
            event("work.output-content.verified");
            alignas(JOBOBJECT_BASIC_PROCESS_ID_LIST) std::array<BYTE, sizeof(JOBOBJECT_BASIC_PROCESS_ID_LIST) + 4 * sizeof(ULONG_PTR)> idStorage{};
            auto ids = (JOBOBJECT_BASIC_PROCESS_ID_LIST*)idStorage.data();
            check(QueryInformationJobObject(job.h, JobObjectBasicProcessIdList, ids, (DWORD)idStorage.size(), nullptr), "job.active.list");
            if (ids->NumberOfAssignedProcesses < 1 || ids->NumberOfProcessIdsInList != ids->NumberOfAssignedProcesses || ids->NumberOfProcessIdsInList > 4) throw Failure{"job.active.assert", ids->NumberOfAssignedProcesses};
            std::vector<Handle> waitHandles;
            for (DWORD i = 0; i < ids->NumberOfProcessIdsInList; i++) {
                waitHandles.emplace_back(OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, (DWORD)ids->ProcessIdList[i]));
                check(waitHandles.back().h != nullptr, "job.process.wait-handle");
            }
            DWORD liveCount = 0;
            for (const auto& handle : waitHandles) if (WaitForSingleObject(handle.h, 0) != WAIT_OBJECT_0) liveCount++;
            if (liveCount == 0) throw Failure{"job.cancel.no-live-positive", ERROR_PROCESS_ABORTED};
            bool liveDescendant = liveCount > 1 && GetFileAttributesW((root + L"\\work\\grandchild-ready.txt").c_str()) != INVALID_FILE_ATTRIBUTES;
            ULONGLONG started = GetTickCount64();
            check(CloseHandle(job.h), "job.close.cancel"); job.h = nullptr;
            for (const auto& handle : waitHandles) {
                ULONGLONG elapsed = GetTickCount64() - started;
                if (elapsed >= 2000 || WaitForSingleObject(handle.h, (DWORD)(2000 - elapsed)) != WAIT_OBJECT_0) throw Failure{"job.cancel.timeout", WAIT_TIMEOUT};
            }
            std::cout << "{\"stage\":\"job.kill-on-close.measured\",\"elapsedMs\":" << (GetTickCount64() - started) << ",\"trackedProcessCount\":" << ids->NumberOfProcessIdsInList << ",\"liveProcessCount\":" << liveCount << ",\"liveDescendant\":" << (liveDescendant ? "true" : "false") << ",\"code\":0}" << std::endl;
            if (!liveDescendant) event("descendant.cancel.not-tested.no-live-descendant", ERROR_NOT_SUPPORTED);
            if (code != 0) throw Failure{"child.fixture", code};
            if (accessFile(root + L"\\work\\positive.txt", GENERIC_READ)) throw Failure{"positive.output.missing", ERROR_FILE_NOT_FOUND};
            event("filesystem.fixture.passed");
            if (!nodeCompatible) throw Failure{"node.compatibility.failed", ERROR_NOT_SUPPORTED};
        } catch (...) {
            if (WaitForSingleObject(process.h, 0) != WAIT_OBJECT_0) check(TerminateProcess(process.h, 70), "child.failure.terminate");
            if (job.h) check(TerminateJobObject(job.h, 70), "job.failure.terminate");
            if (WaitForSingleObject(process.h, 2000) != WAIT_OBJECT_0) throw Failure{"child.failure.termination-timeout", WAIT_TIMEOUT};
            event("child.failure.terminated");
            throw;
        }
    } catch (Failure f) { event(f.stage, f.code); exitCode = 1; }
    // Ownership comes from successful CREATE_NEW/CreateDirectory, never a pre-existing name.
    if (rootCreated) {
        try {
            PACL acl = nullptr; PSID actualOwner = nullptr; PSECURITY_DESCRIPTOR sd = nullptr;
            DWORD e = GetNamedSecurityInfoW((LPWSTR)root.c_str(), SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION, &actualOwner, nullptr, &acl, nullptr, &sd);
            if (e) throw Failure{"cleanup.owner.query", e};
            bool matches = sidString(actualOwner) == owner;
            LocalFree(sd);
            if (!matches || (GetFileAttributesW(root.c_str()) & FILE_ATTRIBUTE_REPARSE_POINT)) throw Failure{"cleanup.owner.assert", ERROR_ACCESS_DENIED};
            event("cleanup.owner-and-absolute-path.verified");
            removeOwnedTree(root); event("cleanup.owned-directory");
        }
        catch (Failure f) { event(f.stage, f.code); exitCode = 1; }
    }
    if (profile.created) {
        HRESULT hr = DeleteAppContainerProfile(profile.name.c_str());
        event("cleanup.owned-profile", (DWORD)hr);
        if (FAILED(hr)) exitCode = 1;
    }
    return exitCode;
}
int wmain(int argc, wchar_t** argv) {
    std::cout << "{\"helperVersion\":\"" << VERSION << "\",\"productionReady\":false}" << std::endl;
    try {
        if (argc == 2 && !wcscmp(argv[1], L"--capability-report")) {
            for (const wchar_t* name : {L"registryRead", L"lpacNetworking", L"lpacNetworkInterfaceInfo"}) {
                PSID* groups = nullptr; PSID* sids = nullptr; DWORD groupCount = 0, sidCount = 0;
                check(DeriveCapabilitySidsFromName(name, &groups, &groupCount, &sids, &sidCount), "capability.derive");
                for (DWORD i = 0; i < sidCount; i++) { std::cout << "{\"capabilityName\":\"" << utf8(name) << "\",\"sid\":\"" << utf8(sidString(sids[i])) << "\"}" << std::endl; LocalFree(sids[i]); }
                for (DWORD i = 0; i < groupCount; i++) LocalFree(groups[i]);
                LocalFree(groups); LocalFree(sids);
            }
            return 0;
        }
        if (argc == 10 && !wcscmp(argv[1], L"--child")) {
            std::array<unsigned short, 4> ports{};
            for (int i = 0; i < 4; i++) { unsigned long port = wcstoul(argv[3 + i], nullptr, 10); if (port == 0 || port > 65535) return 64; ports[i] = (unsigned short)port; }
            return child(argv[2], ports, argv[7], wcstoul(argv[8], nullptr, 10), (uintptr_t)_wcstoui64(argv[9], nullptr, 10));
        }
        if (argc == 3 && !wcscmp(argv[1], L"--grandchild")) {
            std::wstring root = argv[2];
            if (accessFile(root + L"\\outside\\fake-secret.txt", GENERIC_READ) != ERROR_ACCESS_DENIED) return 32;
            writeFile(root + L"\\work\\grandchild-ready.txt", "Restricted descendant ready");
            Sleep(30000); return 0;
        }
        if ((argc == 3 || argc == 4) && !wcscmp(argv[1], L"--self-test")) return selfTest(argv[2], argc == 4 ? argv[3] : L"");
        event("arguments.unsupported", ERROR_INVALID_PARAMETER); return 64;
    } catch (Failure f) { event(f.stage, f.code); return 1; }
}
