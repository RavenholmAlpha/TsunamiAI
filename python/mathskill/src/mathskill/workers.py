"""Run document work in separate processes, many at a time.

A malformed PDF can hang or crash its parser. In a process of its own it fails alone, while the
task around it goes on and can still be cancelled.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from concurrent.futures import Future, ThreadPoolExecutor
import contextlib
import ctypes
from dataclasses import dataclass
import json
import os
from pathlib import Path
import queue
import signal
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any, BinaryIO, Literal

from .core import MathSkillError

if os.name == "nt":
    from ctypes import wintypes as _wintypes

    _JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION_CLASS = 1
    _JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS = 9
    _JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000

    class _IO_COUNTERS(ctypes.Structure):
        _fields_ = [
            ("ReadOperationCount", ctypes.c_uint64),
            ("WriteOperationCount", ctypes.c_uint64),
            ("OtherOperationCount", ctypes.c_uint64),
            ("ReadTransferCount", ctypes.c_uint64),
            ("WriteTransferCount", ctypes.c_uint64),
            ("OtherTransferCount", ctypes.c_uint64),
        ]

    class _JOBOBJECT_BASIC_LIMIT_INFORMATION(ctypes.Structure):
        _fields_ = [
            ("PerProcessUserTimeLimit", ctypes.c_int64),
            ("PerJobUserTimeLimit", ctypes.c_int64),
            ("LimitFlags", _wintypes.DWORD),
            ("MinimumWorkingSetSize", ctypes.c_size_t),
            ("MaximumWorkingSetSize", ctypes.c_size_t),
            ("ActiveProcessLimit", _wintypes.DWORD),
            ("Affinity", ctypes.c_size_t),
            ("PriorityClass", _wintypes.DWORD),
            ("SchedulingClass", _wintypes.DWORD),
        ]

    class _JOBOBJECT_EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
        _fields_ = [
            ("BasicLimitInformation", _JOBOBJECT_BASIC_LIMIT_INFORMATION),
            ("IoInfo", _IO_COUNTERS),
            ("ProcessMemoryLimit", ctypes.c_size_t),
            ("JobMemoryLimit", ctypes.c_size_t),
            ("PeakProcessMemoryUsed", ctypes.c_size_t),
            ("PeakJobMemoryUsed", ctypes.c_size_t),
        ]

    class _JOBOBJECT_BASIC_ACCOUNTING_INFORMATION(ctypes.Structure):
        _fields_ = [
            ("TotalUserTime", ctypes.c_int64),
            ("TotalKernelTime", ctypes.c_int64),
            ("ThisPeriodTotalUserTime", ctypes.c_int64),
            ("ThisPeriodTotalKernelTime", ctypes.c_int64),
            ("TotalPageFaultCount", _wintypes.DWORD),
            ("TotalProcesses", _wintypes.DWORD),
            ("ActiveProcesses", _wintypes.DWORD),
            ("TotalTerminatedProcesses", _wintypes.DWORD),
        ]

    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _kernel32.CreateJobObjectW.argtypes = [_wintypes.LPVOID, _wintypes.LPCWSTR]
    _kernel32.CreateJobObjectW.restype = _wintypes.HANDLE
    _kernel32.SetInformationJobObject.argtypes = [_wintypes.HANDLE, ctypes.c_int, _wintypes.LPVOID, _wintypes.DWORD]
    _kernel32.SetInformationJobObject.restype = _wintypes.BOOL
    _kernel32.AssignProcessToJobObject.argtypes = [_wintypes.HANDLE, _wintypes.HANDLE]
    _kernel32.AssignProcessToJobObject.restype = _wintypes.BOOL
    _kernel32.QueryInformationJobObject.argtypes = [
        _wintypes.HANDLE,
        ctypes.c_int,
        _wintypes.LPVOID,
        _wintypes.DWORD,
        ctypes.POINTER(_wintypes.DWORD),
    ]
    _kernel32.QueryInformationJobObject.restype = _wintypes.BOOL
    _kernel32.TerminateJobObject.argtypes = [_wintypes.HANDLE, _wintypes.UINT]
    _kernel32.TerminateJobObject.restype = _wintypes.BOOL
    _kernel32.CloseHandle.argtypes = [_wintypes.HANDLE]
    _kernel32.CloseHandle.restype = _wintypes.BOOL

    _WINDOWS_JOBS: dict[int, int] = {}
    _WINDOWS_JOBS_LOCK = threading.Lock()


def _create_windows_job(process: subprocess.Popen[bytes]) -> int | None:
    """Attach a newly spawned Windows child to a kill-on-close Job Object for reliable grandchild cleanup."""
    if os.name != "nt":
        return None
    proc_handle = getattr(process, "_handle", None)
    if not proc_handle:
        return None
    job = _kernel32.CreateJobObjectW(None, None)
    if not job:
        return None
    info = _JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
    info.BasicLimitInformation.LimitFlags = _JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if not _kernel32.SetInformationJobObject(
        job, _JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS, ctypes.byref(info), ctypes.sizeof(info)
    ):
        _kernel32.CloseHandle(job)
        return None
    if not _kernel32.AssignProcessToJobObject(job, int(proc_handle)):
        _kernel32.CloseHandle(job)
        return None
    with _WINDOWS_JOBS_LOCK:
        _WINDOWS_JOBS[process.pid] = int(job)
    return int(job)


def _query_windows_job(pid: int) -> tuple[int, float] | None:
    """Return (active_processes, cpu_seconds) for a tracked Windows Job Object, or None."""
    if os.name != "nt":
        return None
    with _WINDOWS_JOBS_LOCK:
        job = _WINDOWS_JOBS.get(pid)
    if not job:
        return None
    acct = _JOBOBJECT_BASIC_ACCOUNTING_INFORMATION()
    if not _kernel32.QueryInformationJobObject(
        job, _JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION_CLASS, ctypes.byref(acct), ctypes.sizeof(acct), None
    ):
        return None
    cpu_seconds = (acct.TotalUserTime + acct.TotalKernelTime) / 1e7
    return int(acct.ActiveProcesses), cpu_seconds


def _terminate_windows_job(pid: int) -> bool:
    """Terminate all processes (including detached grandchildren) in a tracked Windows Job Object."""
    if os.name != "nt":
        return False
    with _WINDOWS_JOBS_LOCK:
        job = _WINDOWS_JOBS.get(pid)
    if not job:
        return False
    return bool(_kernel32.TerminateJobObject(job, 1))


def _close_windows_job(pid: int) -> None:
    """Release the Windows Job Object handle for pid (KILL_ON_JOB_CLOSE ensures no stray descendants remain)."""
    if os.name != "nt":
        return
    with _WINDOWS_JOBS_LOCK:
        job = _WINDOWS_JOBS.pop(pid, None)
    if job:
        _kernel32.CloseHandle(job)


# What a worker runs first. Its group is ended with it, and with it what it started and detached: a
# process whose parent has ended is no longer found as a descendant. (An option of Popen would do
# the same, but with a fork.)
OWN_PROCESS_GROUP = "import os as _os; hasattr(_os, 'setpgid') and _os.setpgid(0, 0)"


def python_command(module: str) -> list[str]:
    """Return the command that runs main() of a module of this package in a new Python process.

    Unlike "python -m" it never imports from the current folder, where a random.py may lie.
    """
    package_folder = str(Path(__file__).parents[1])
    code = f"{OWN_PROCESS_GROUP}; import sys; sys.path.append({package_folder!a}); from {module} import main; sys.exit(main())"
    return [sys.executable, "-P", "-c", code]


WORKER_COMMAND = python_command("mathskill.preparation")
TIMEOUT_SECONDS = 600.0
# How much longer than its timeout a worker lives if the process that should stop it is gone.
ORPHAN_GRACE_SECONDS = 30.0
# A run lasts until all that its script has started has ended too, like a solver it did not wait for.
# What does nothing for so long, like a server, is ended.
LEFT_IDLE_SECONDS = 10.0
MAX_PROCESSES = 16
# Windows spawns full Python processes without posix_spawn copy-on-write; cap worker fan-out.
MAX_WINDOWS_PROCESSES = 4
# A process that starts while another one is getting its pipes would inherit them too, and keep them open.
_STARTING = threading.Lock()


class TaskCancelled(MathSkillError):
    """The task was asked to stop and has changed nothing."""


class Finished(subprocess.CompletedProcess):
    """A process that has ended. left: if it left others, whether they were stopped or, being detached from it, go on."""

    def __init__(
        self, process: subprocess.Popen[bytes], output: bytes, errors: bytes, left: Literal["stopped", "running"] | None
    ):
        super().__init__(process.args, process.returncode, output, errors)
        self.left = left


# Called with the ID of each worker when it starts (True) and when it and its group are gone (False).
# The kernel passes this on to its Host, which ends the groups of a kernel that has crashed.
report_worker: Callable[[int, bool], None] = lambda _pid, _running: None


@dataclass(frozen=True)
class TaskControl:
    """How a long library task reports to whoever started it, and is steered by them."""

    on_progress: Callable[[dict], None] = lambda _progress: None
    should_stop: Callable[[], bool] = lambda: False
    # Runs the short steps that use the library, so they never overlap with other requests.
    run_exclusive: Callable[[Callable[[], Any]], Any] = lambda step: step()

    def raise_if_stopped(self) -> None:
        if self.should_stop():
            raise TaskCancelled("cancelled")


def run_in_workers(
    requests: dict[str, dict], should_stop: Callable[[], bool]
) -> Iterator[tuple[str, dict | Exception]]:
    """Yield the result of each request, or the error it failed with, as soon as it is known.

    Once should_stop returns true this ends early and kills the workers still running.
    """
    stopped = threading.Event()
    cap = MAX_WINDOWS_PROCESSES if os.name == "nt" else MAX_PROCESSES
    pool = ThreadPoolExecutor(max_workers=max(1, min((os.cpu_count() or 2) - 1, cap)))
    try:
        finished: queue.SimpleQueue[tuple[str, Future]] = queue.SimpleQueue()
        for key, request in requests.items():
            pool.submit(_run_worker, request, stopped.is_set).add_done_callback(lambda future, key=key: finished.put((key, future)))
        left = len(requests)
        while left and not should_stop():
            try:
                # Wake up without a result too: one slow file must not delay a cancellation.
                key, future = finished.get(timeout=0.5)
            except queue.Empty:
                continue
            left -= 1
            error = future.exception()
            yield key, future.result() if error is None else error
    finally:
        stopped.set()
        pool.shutdown(cancel_futures=True)


def _run_worker(request: dict, should_stop: Callable[[], bool]) -> dict:
    try:
        finished = run_process(
            WORKER_COMMAND, input=json.dumps(request).encode("ascii"), timeout=TIMEOUT_SECONDS, should_stop=should_stop
        )
    except OSError as exc:
        raise MathSkillError(f"could not start the extraction process: {exc}") from exc
    except subprocess.TimeoutExpired:
        raise MathSkillError(f"extraction took longer than {TIMEOUT_SECONDS:.0f} s") from None
    try:
        response = json.loads(finished.stdout)
    except ValueError:
        last_words = finished.stderr.decode("utf-8", "replace").strip().splitlines()[-1:]
        raise MathSkillError(
            f"extraction stopped unexpectedly (exit code {finished.returncode})"
            + (f": {last_words[0][:300]}" if last_words else "")
        ) from None
    if not response["ok"]:
        raise MathSkillError(response["error"])
    return response["result"]


def run_process(
    command: list[str],
    *,
    timeout: float,
    should_stop: Callable[[], bool] = lambda: False,
    input: bytes = b"",
    max_output: int | None = None,
    **options: Any,
) -> Finished:
    """Run a process like subprocess.run, but end it and raise TaskCancelled once should_stop returns true.

    What the process has started and left is waited for as long as it works, and then ended. Of a longer
    output than max_output the beginning and the end are kept, and between them how much is left out.
    """
    if should_stop():
        raise TaskCancelled("cancelled")
    # Input through a pipe would be lost: communicate() stops sending it after its first timeout.
    with tempfile.TemporaryFile() as stdin:
        stdin.write(input)
        stdin.seek(0)
        process = _start(command, stdin=stdin, **options)
    _create_windows_job(process)
    report_worker(process.pid, True)
    try:
        return _wait_for(process, timeout, should_stop, max_output)
    finally:
        _close_windows_job(process.pid)
        report_worker(process.pid, False)


class _Reader(threading.Thread):
    """Reads a pipe until all who hold its other end have closed it."""

    def __init__(self, pipe: BinaryIO, max_output: int | None):
        super().__init__(daemon=True)
        self._pipe = pipe
        self._half = sys.maxsize if max_output is None else max_output // 2
        self._beginning, self._end = bytearray(), bytearray()
        self.received = 0
        self.start()

    def run(self) -> None:
        with self._pipe:
            while piece := self._pipe.read1(65536):
                room = self._half - len(self._beginning)
                self._beginning += piece[:room]
                self._end += piece[room:]
                if len(self._end) > 4 * self._half:
                    del self._end[: -self._half]
                self.received += len(piece)

    def output(self) -> bytes:
        beginning, end = bytes(self._beginning), bytes(self._end[-self._half :])
        left_out = self.received - len(beginning) - len(end)
        return beginning + (b"\n[... %d bytes left out ...]\n" % left_out if left_out > 0 else b"") + end


def _wait_for(
    process: subprocess.Popen[bytes], timeout: float, should_stop: Callable[[], bool], max_output: int | None
) -> Finished:
    deadline = time.monotonic() + timeout
    readers = [_Reader(pipe, max_output) for pipe in (process.stdout, process.stderr)]

    def is_over() -> bool:
        return should_stop() or time.monotonic() >= deadline

    while process.poll() is None and not is_over():
        _pause(readers)
    has_ended = process.returncode is not None
    has_left = has_ended and _outlive(process.pid, readers, is_over)
    if not has_ended:
        _kill_tree(process)
        with contextlib.suppress(subprocess.TimeoutExpired):
            process.wait(3)
    elif has_left:
        _kill_group(process.pid)
    until = time.monotonic() + 3
    for reader in readers:
        reader.join(max(0.0, until - time.monotonic()))
    if (has_left or not has_ended) and should_stop():
        raise TaskCancelled("cancelled")
    output, errors = (reader.output() for reader in readers)
    if not has_ended:
        raise subprocess.TimeoutExpired(process.args, timeout, output, errors)
    goes_on = any(reader.is_alive() for reader in readers)
    return Finished(process, output, errors, left=("running" if goes_on else "stopped") if has_left else None)


def _pause(readers: list[_Reader]) -> None:
    """Wait for the end of an output, but not long: somebody may want to stop."""
    for reader in readers:
        if reader.is_alive():
            reader.join(0.1)
            return
    time.sleep(0.02)


def _outlive(group: int, readers: list[_Reader], is_over: Callable[[], bool]) -> bool:
    """Wait for what a process has left as long as that writes or computes, and say whether it is there still."""
    written, used = -1, {}
    look_at = time.monotonic() + 0.2
    while any(reader.is_alive() for reader in readers) or _group_is_running(group):
        if is_over():
            return True
        if time.monotonic() >= look_at:
            written_before, used_before = written, used
            written, used = sum(reader.received for reader in readers), _processor_seconds(group)
            computed = sum(used.values()) - sum(used_before.get(pid, 0.0) for pid in used)
            if written == written_before and used.keys() <= used_before.keys() and computed < LEFT_IDLE_SECONDS / 10:
                return True
            look_at = time.monotonic() + LEFT_IDLE_SECONDS
        _pause(readers)
    return False


def _hide_open_fds_from_children(keep: set[int]) -> None:
    """Ensure native-library or parent-inherited FDs are not leaked by macOS posix_spawn."""
    try:
        entries = os.listdir("/dev/fd")
    except OSError:
        return
    for entry in entries:
        try:
            fd = int(entry)
        except ValueError:
            continue
        if fd < 3 or fd in keep:
            continue
        with contextlib.suppress(OSError):
            if os.get_inheritable(fd):
                os.set_inheritable(fd, False)


def _start(command: list[str], **options: Any) -> subprocess.Popen[bytes]:
    if os.name == "nt":
        no_window = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        if no_window:
            options["creationflags"] = options.get("creationflags", 0) | no_window
    with _STARTING:
        if sys.platform == "darwin":
            keep = {0, 1, 2, *(int(fd) for fd in options.get("pass_fds", ()))}
            _hide_open_fds_from_children(keep)
        return subprocess.Popen(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            # On macOS this, and no option cwd, is what starts a process without a fork. A fork of a
            # kernel of gigabytes stops all its threads for so long that it answers nobody. Python
            # opens files in a way that no process inherits them; _hide_open_fds_from_children covers
            # descriptors opened by native libraries or inherited from parent processes.
            close_fds=sys.platform != "darwin",
            **options,
        )


def _kill_tree(process: subprocess.Popen[bytes]) -> None:
    """Kill a process and all it has started: its descendants, also in a session of their own, and its group."""
    if os.name == "nt":
        if not _terminate_windows_job(process.pid):
            with contextlib.suppress(OSError):
                _start(["taskkill", "/pid", str(process.pid), "/t", "/f"]).communicate()
        with contextlib.suppress(OSError):
            process.kill()
        return
    with contextlib.suppress(OSError):
        process.send_signal(signal.SIGSTOP)  # so that it starts nothing more
    started = _descendants(process.pid)
    with contextlib.suppress(OSError):
        process.kill()
    for pid in started:
        with contextlib.suppress(OSError):
            os.kill(pid, signal.SIGKILL)
    _kill_group(process.pid)


def _kill_group(pid: int) -> None:
    """Kill what is left of the process group that a worker made for itself."""
    if os.name == "nt":
        if not _terminate_windows_job(pid):
            with contextlib.suppress(OSError):
                _start(["taskkill", "/pid", str(pid), "/t", "/f"]).communicate()
        return
    with contextlib.suppress(AttributeError, OSError):
        os.killpg(pid, signal.SIGKILL)


def _group_is_running(pid: int) -> bool:
    if os.name == "nt":
        stats = _query_windows_job(pid)
        return bool(stats and stats[0] > 0)
    try:
        os.killpg(pid, 0)
    except (AttributeError, OSError):
        return False
    return True


def _processor_seconds(group: int) -> dict[int, float]:
    """Return by its ID how long each process of a group has computed so far."""
    if os.name == "nt":
        stats = _query_windows_job(group)
        return {group: stats[1]} if stats and stats[0] > 0 else {}
    seconds = {}
    for pid, pgid, used in _list_processes("pid=,pgid=,time="):
        if int(pgid) == group:
            parts = used.replace(b"-", b":").split(b":")  # 2-03:04:05 are two days, or 184:05.67 minutes
            seconds[int(pid)] = sum(float(part) * unit for part, unit in zip(reversed(parts), (1, 60, 3600, 86400)))
    return seconds


def _descendants(pid: int) -> list[int]:
    children: dict[int, list[int]] = {}
    for child, parent in _list_processes("pid=,ppid="):
        children.setdefault(int(parent), []).append(int(child))
    found = list(children.get(pid, []))
    for parent in found:
        found.extend(children.get(parent, []))
    return found


def _list_processes(columns: str) -> list[list[bytes]]:
    if os.name == "nt":
        return []
    try:
        listing, _ = _start(["/bin/ps", "-A", "-o", columns]).communicate()
    except OSError:
        return []
    return [line.split() for line in listing.splitlines()]
