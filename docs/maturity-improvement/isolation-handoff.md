# Native Isolation Handoff

Task t9, attempt b5499141-a291-4f59-b90b-7a51c32d7db6. Date: 2026-10-26, Asia/Shanghai.

## Result And Product Boundary

**Partial native prototype, not a deliverable isolation backend. F07-A/C remain incomplete.** The prototype demonstrates real Windows AppContainer/LPAC authorization behavior and some file/IPC controls; it does not run the Engine. Node, network runtime initialization, and legitimate descendant creation fail in the tested configuration. No provider broker or controlled export has been delivered. No isolation or release approval is claimed.

The existing product files, including execution-isolation.ts, EngineAdapter, AgentEngine, shared contracts, desktop, and renderer, were not changed by t9. The registered backend remains none; isolated.available remains false, and isolated still fails closed before credentials/preparation/spawn. A compiled helper or JSON evidence report cannot enable it. The application budget proxy is not an OS-isolation broker. MCP, plugins, terminals, browsers, provider networking, and subagents have no supported isolated route; the whole isolated launch is refused rather than proxying them through the Host.

Requirements and earlier runtime/frontend handoffs were read before implementation. All existing workspace edits were preserved. This task added the C++ prototype, two explicitly opt-in scripts, one evidence-classification fixture/test pair, this handoff, and its dedicated output directory only. apply_patch was not installed (Get-Command returned 1); read-before-edit tools were used. No dependency installation/rebuild, privilege change, firewall/loopback exception, existing-profile change, existing-directory ACL change, registry mutation, real secret, model call, repository hook, or upstream/Engine/vault source edit was performed. The captain's amended contract permits normal build output in vault/dist and dist-* only.

## Reproduction

Run these from the repository root in an existing PowerShell session:

~~~powershell
& ./scripts/build-isolation-native.ps1
& ./scripts/verify-native-isolation.ps1 -RunOwnedPrototype -NodeCompatibility
& ./output/maturity-improvement/isolation/tsunami-isolation.exe --capability-report
node scripts/verify-product.mjs tests/native-isolation.test.ts
~~~

The native execution command **currently exits 1**, not 0. Its per-dimension failures must remain visible. It creates new synthetic resources; do not run it silently as a capability probe or as part of normal application startup. The two switches explicitly opt into owned profile/directory creation and a copied Node compatibility test. The runner refuses stale source/binary hashes, existing fixture roots, non-Valid Node signatures, and a reparse-point Node source. It does not authorize production execution.

The build is pinned to installed MSVC 14.44.35207 (cl 19.44.35219.0), Windows SDK 10.0.26100.0, x64, static MSVC CRT, explicit include/library paths, /W4 /WX /sdl /guard:cf /Brepro and a non-incremental reproducible link. Ambient CL/_CL_/LINK/_LINK_/INCLUDE/LIB/LIBPATH options are removed only in the build process. This builds our helper, not repository native dependencies. Two consecutive final builds produced the same SHA-256:

- helper: 3ADA1AD30491607CBA5EE8687CA8AC903F239A72997F47554F05AFB2DD4AE927
- C++ source: EABD6441F46EFB69C79A3919B9E200899FE55AAF117317BC684FDE4E8464CCDC
- installed compiler: 69106B595BEC828CBF942321F98A0CD3A1FC7D6B8460B0B6B7A07A387FCB309C
- copied signed Node 24.20.0: 5C976096E04E5C2C1F091938926234CC9FBEBFE9787DDD149351B3B0ECC707B5

These hashes bind local source evidence; there is no signed release helper, packaged backend, or external reproducible-builder attestation.

## Actual OS Evidence

The final artifact is output/maturity-improvement/isolation/native-run.jsonl, with OS/version/time/hash/root/Node-signature data in native-run-metadata.json. Windows is 10.0.19045.0. build-report.json binds the source/compiler/binary. runtime-authorization.json records only fixed Winsock ACL metadata and public capability derivation, not registry values or an ACL mutation.

| Dimension | Actual positive/control | Actual negative/error | Classification |
| --- | --- | --- | --- |
| Profile/token | New random owned profile; suspended target token queried as AppContainer; SID exactly matches created profile; capabilities count 0; integrity RID 4096 | A newer LPAC token information class returns Win32 87 | Token identity verified; direct LPAC info class unsupported, not proof LPAC is unavailable |
| LPAC authorization before resume | A separate ordinary AppContainer token, never resumed, opens an own file authorized to ALL_APPLICATION_PACKAGES; target token opens an own file authorized to ALL_RESTRICTED_APPLICATION_PACKAGES | Target actual token gets ERROR_ACCESS_DENIED=5 on the AAP-only own file | Paired compatible LPAC authorization evidence, not just an SDK flag; no ordinary-AppContainer execution fallback |
| Job before resume | Extended limits set and queried; active process cap 4, process memory 256 MiB, total 512 MiB, kill-on-close; neither breakaway flag enabled; actual membership queried after assignment | Any failed token/policy/assignment prevents ResumeThread | Verified for actual fixture and copied Node startup, not a complete failure-injection matrix |
| Files | Actual legal-input byte read; new dedicated work file write; parent verifies output content | Read-only input write=5; outside synthetic secret read/write=5; owned junction to that outside directory read/write=5; parent sentinel bytes unchanged | Real file positive/negative controls passed |
| Host IPC/handles | Host opens its own unique pipe and own fake-secret file | Restricted fixture pipe open=5, PROCESS_DUP_HANDLE plus query access to own fixture Host=5; marked-inheritable fake file handle is invalid in restricted fixture (6) | Those local controls passed; not proof about all Windows IPC endpoints |
| Network | Host real TCP4/UDP4/TCP6/UDP6 loopback listener/send/receive controls all succeed | LPAC WSAStartup=10107; fixed Winsock catalog KEY_READ open=5; each restricted transport is explicitly not_run because initialization failed | ERROR / not verified, **not** successful TCP/UDP policy denial |
| Node | Signed installed Node copied into a new read-only executable base; actual suspended token and Job verified before resume | Exit 2147483651 (0x80000003); dedicated diagnostic output says WSAStartup: (10107), no JS artifact | Runtime compatibility failed; no Engine run claimed |
| Legitimate descendants | Explicit same-profile zero-cap LPAC attributes attempted; child-process mitigation flags queried as 0 | Default inherited creation and explicit LPAC CreateProcessW both returned 5; no ready marker from a legitimate grandchild | ERROR; cannot claim successful inheritance or usable shell/subagent spawning |
| Cancellation | A still-live fixture publishes its report atomically and waits; Host closes the Job and waits on each returned Job process handle within a single 2 s budget | Final elapsed coarse GetTickCount64=0 ms; liveDescendant=false; no legitimate grandchild positive | Job-close termination measured for returned Job members only; whole legitimate tree/crash acceptance remains unverified |
| Engine/broker/export | Product continues refusing isolated, with no local fallback | Not implemented/tested as a usable backend | F07-A/C incomplete |

The paired LPAC check duplicates the **actual suspended target token** as an impersonation token, performs only CreateFile read checks against newly owned synthetic files, and restores identity with a noncopyable RAII guard. All exceptions after impersonation unwind through RevertToSelf. A failed revert terminates the helper rather than continuing cleanup under an unintended identity. No Host credentials/token/file/pipe handle is passed to the target. The native fixture has bInheritHandles=false. Only the copied Node diagnostic variant inherits a precise HANDLE_LIST: read-only NUL input and one writable file inside the owned work copy, with stdout and stderr sharing that file. No listener, Host endpoint, token, or fake-secret handle is on that list.

CheckTokenMembershipEx diagnostics are retained, but all returned false even with valid impersonation-token calls; they are **not** used as LPAC proof. TokenAccessInformation flags are logged as an opaque number, not interpreted using undocumented bit definitions. The stable SID/capability/integrity queries plus paired actual authorization behavior and pre-resume Job membership are the evidence used.

## Concrete Compatibility Blocker

The fixed Winsock catalog key's existing DACL grants its package read access to AAP and a capability SID. DeriveCapabilitySidsFromName identifies that SID as registryRead, not lpacNetworking or lpacNetworkInterfaceInfo. The target LPAC token cannot open that key (5); both the native network fixture and the copied Node report WSAStartup=10107. Node emits that error before it can write its synthetic JavaScript result. Correlation and actual Node output establish the failing runtime phase; this is not a claim that every dependency of Winsock has been exhaustively traced.

No registryRead capability was granted. No system registry/ACL was changed, and no user/Host directory was broadly added to the executable base. Granting broad capabilities merely to run Node would change the security contract and is not an accepted fix here. The newer info class returning 87 was not treated as a blocker by itself: the paired compatible authorization proof was implemented and passed first.

The executable base is only the new base directory containing our static fixture, optionally the signed Node copy, and a fixed synthetic JS fixture. Input is read-only, work is low-integrity writable, outside is owner-only synthetic data, and Windows' pre-existing restricted-package runtime resources remain the shared OS runtime. Original Node installation, Host data, user directories, other projects, and original workspace ACLs are not granted to the profile SID. The implicit AppContainer profile storage and shared-kernel Windows resources are not represented as VM isolation.

## Ownership And Cleanup

Every invocation uses cryptographic random profile naming with the Tsunami.Isolation.t9 prefix. CreateAppContainerProfile must return S_OK; no deriving/reusing/deleting a pre-existing profile. Fixture roots must be absolute local paths with plain existing ancestors and must be created new. Only this newly created root and new descendants receive the dedicated SID ACL. A successful creation flag, real current-owner SID, and root reparse rejection gate cleanup; recursion never follows reparse points. The final root is absent after execution and both directory/profile cleanup events return 0. Child processes are bounded by a Job and test deadlines. The normal-AppContainer control is suspended and terminated, never resumed.

Final profile: Tsunami.Isolation.t9.b544c8e3c28ecdc31711c3a0ec324667. Final dedicated SID: S-1-15-2-343721296-1856490301-2432954366-774555871-755392439-3751153866-4149832656. The metadata file contains the exact final absolute root; do not infer cleanup authority for any other path/profile from the name prefix.

Earlier diagnostic invocations exposed environment-variable error 203 (fixed with explicit synthetic USERPROFILE/APPDATA/LOCALAPPDATA), token membership error 1309 (corrected to an impersonation token), a strict invalid-handle exception (recorded/handled as the actual invalid-handle control), and a report publication sharing race (fixed by close-then-atomic rename). Initial cancellation code incorrectly inferred a descendant from Job membership despite failed legal spawn; that inference was removed. Only the final log's explicit liveDescendant=false / not-tested classification is usable. An intermediate failed compile was followed by an old-binary diagnostic run; final runner source/binary matching prevents repeating that mistake. Those diagnostic records are not passing acceptance evidence.

## Tests And Review Boundary

Seven dedicated unit regressions classify evidence honestly: info-class 87 plus paired proof, missing normal control, identity/IL/capability/pre-resume requirements, network-init errors versus transport denial, Node/descendant failure versus Job timing, all file controls plus unchanged sentinel, malformed/oversized evidence. These tests use synthetic JSON records and do not themselves launch profiles or prove OS security. The separate native command produces the real OS evidence above. Existing runtime-maturity tests exercise actual Engine refusal; this is F07-B protection only.

One expanded focused command (native-isolation plus runtime-maturity) had 24 passing assertions but exited 1 with an unhandled database-closed rejection in RuntimeStore.updateRun, store.ts:1128, from agent-engine.ts:296, after the continuous-output deadline scenario. It must not be counted as passed. The transcribed diagnostic is focused-teardown-diagnostic.log; the captain assigned independent t13 diagnosis. t9 did not modify those runtime/test files or swallow the exception. Dedicated native classification alone passed 7/7. Initial typecheck found a test-array noUncheckedIndexedAccess error; the owned test was corrected and final typecheck passed.

Final serial command results:

| Command | Exit | Evidence |
| --- | --- | --- |
| npm run typecheck | 0 | output/maturity-improvement/isolation/typecheck.log; also rerun by the successful standard build |
| node scripts/verify-product.mjs tests/native-isolation.test.ts | 0 | focused-tests.log, 1 file / 7 tests passed |
| npm run verify:product | **1** | product-final.log, started 15:26:13, 145.35 s, 201 files / 1100 tests passed / 3 original skips, **2 unhandled database-closed errors** |
| npm run build | 0 | build-final.log; renderer 1981 modules in 29.82 s; Electron/preload/vault bundle and browser staging succeeded; existing large-chunk warning retained |
| native opt-in command with NodeCompatibility | **1** | native-run.jsonl and metadata; partial real OS controls only |

The full product failures arise in message-queue.test.ts (partial Goal metrics after abort) and runtime-maturity.test.ts (continuous output deadline), both at RuntimeStore.updateRun from AgentEngine's late catch. Passing assertions do not cancel these unhandled errors. t13 performs independent read-only diagnosis; t9 made no lifecycle fix. The compute/build window was returned first to that diagnostic, then to t4 independent validation. Only the source and evidence recorded in the manifest belong to this t9 observation; subsequent fixes/rebuilds need their own binding and rerun.

Normal-control verification was tightened before the final native freeze to query actual AppContainer state, matching SID, and zero capabilities before the AAP positive. That final C++-only change was compiled twice reproducibly and the actual OS matrix rerun; it changes no TypeScript or normal npm build input. No independent security review, packaged helper/Engine path, source-level whole-product acceptance, clean-machine installation, or release approval is implied by local build success.

## Next Authorized Work

1. Obtain an explicitly reviewed runtime strategy that initializes the required Node/WinSock facilities without broad registry/Host access or machine policy changes. A different already provisioned Windows test system may help compatibility diagnosis, but a newer SDK/API alone is not security evidence.
2. Resolve same-policy legitimate child creation with an actual positive and token/resource/Job verification. A rejected child process does not prove inherited usable tools.
3. If the current shared-kernel runtime cannot satisfy the contract with narrow resources, use an independently prepared Hyper-V/VM/container test environment with a minimal read-only OS/Node/Engine image, no credential/Host mounts, no network by default, and an explicit narrow broker transport. This is an external authorized prerequisite; no VM/tool/image installation was attempted here.
4. Only after those positives: implement and independently review Engine routing, provider-only bounded/identity-bound broker requests, same-boundary tools/subagents, unsupported extension refusal, complete transport/IPC/escape/crash tests, and non-hooking bounded/versioned/reparse-safe controlled export. Then package and independently repeat the OS matrix. Do not flip product availability based on this prototype.
