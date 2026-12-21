"""Project boundaries and durable local records."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
import errno
import hashlib
import json
import os
from pathlib import Path, PureWindowsPath
import re
import tempfile

from filelock import FileLock, Timeout

SCHEMA_VERSION = 1
SETTINGS = {"schema_version": SCHEMA_VERSION, "network_policy": "local_only", "embedding_profile": None}
# Rebuilding the index of a library of thousands of papers holds its lock for up to a minute.
LOCK_TIMEOUT_SECONDS = 120
RESERVED_NAMES = {"con", "prn", "aux", "nul", *(f"com{i}" for i in range(1, 10)), *(f"lpt{i}" for i in range(1, 10))}


class MathSkillError(ValueError):
    """A recoverable project, input, or integrity error."""


class InvalidId(MathSkillError):
    """No paper, block, card or profile can have this ID."""


def validate_id(value: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,99}", value):
        raise InvalidId("ID must use 1-100 letters, numbers, dots, underscores or hyphens")
    if value.split(".")[0].lower() in RESERVED_NAMES or value.endswith("."):
        raise InvalidId("ID is a reserved or invalid Windows filename")
    return value


def read_json(path: Path) -> dict:
    path = Path(path)
    try:
        if path.is_dir():
            raise IsADirectoryError(errno.EISDIR, os.strerror(errno.EISDIR), str(path))
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except (ValueError, OSError) as exc:
        raise MathSkillError(f"Cannot read JSON {path}: {exc}") from exc


def without_nonfinite(value):
    """Return JSON data with null for NaN and infinities, which JSON cannot express."""
    return json.loads(json.dumps(value), parse_constant=lambda _: None)


def atomic_json(path: Path, value) -> None:
    path = Path(path)
    content = json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    path.parent.mkdir(exist_ok=True)  # not the folders above it: a library that was moved away stays away
    fd, temp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


# str.splitlines() also splits on these, and json.dumps(ensure_ascii=False) writes them as they are.
_LINE_SEPARATORS = str.maketrans({"\u0085": "\\u0085", "\u2028": "\\u2028", "\u2029": "\\u2029"})


def jsonl_line(record) -> str:
    """Return a record as one line that every reader takes for one line.

    The first release of the kernel reads JSON lines with str.splitlines(); PDF text contains the
    separators above, and that release could no longer read a library that stores them unescaped.
    """
    return json.dumps(record, ensure_ascii=False, sort_keys=True).translate(_LINE_SEPARATORS) + "\n"


def read_jsonl(path: Path) -> list:
    """Parse a JSON-lines file, splitting only where a newline ends a record.

    Earlier versions wrote U+2028, U+2029 and U+0085 unescaped, where str.splitlines() would cut
    a record in half.
    """
    records, faults = read_jsonl_lines(path)
    if faults:
        number, reason = faults[0]
        raise MathSkillError(f"Cannot read line {number} of {path}: {reason}")
    return records


def read_jsonl_lines(path: Path) -> tuple[list, list[tuple[int, str]]]:
    """Return the records of a JSON-lines file, and the number and fault of every line that is none."""
    records: list = []
    faults: list[tuple[int, str]] = []
    path = Path(path)
    try:
        if path.is_dir():
            raise IsADirectoryError(errno.EISDIR, os.strerror(errno.EISDIR), str(path))
        with path.open("rb") as handle:
            for number, line in enumerate(handle, 1):
                if line.strip():
                    try:
                        records.append(json.loads(line))
                    except ValueError as exc:
                        faults.append((number, str(exc)))
    except OSError as exc:
        raise MathSkillError(f"Cannot read {path}: {exc}") from exc
    return records, faults


def portable_relpath(relative: Path) -> Path:
    """Rename the path parts Project.path() cannot address; keep every other name as it is.

    macOS and Linux allow ":" and "\\" in filenames. The digest of the original name keeps
    renamed files distinct and gives a repeated import the same path again.
    """
    parts = []
    for part in relative.parts:
        safe = re.sub(r"[:\\]", "_", part).rstrip(" .")
        if safe != part:
            stem, suffix = os.path.splitext(safe)
            digest = hashlib.sha256(part.encode("utf-8", "surrogatepass")).hexdigest()[:8]
            safe = f"{stem or 'file'}-{digest}{suffix}"
        parts.append(safe)
    return Path(*parts)


class Project:
    def __init__(self, root: str | Path):
        self.root = Path(root).expanduser().resolve()
        if not self.path("mathskill.json").exists():
            self.require_folder()
            raise MathSkillError("Project is not initialized; run init with an explicit --project path")
        try:
            self.config = self.read_settings()
        except MathSkillError:
            self.config = SETTINGS  # a check names the damaged file, and a rebuild writes it again
        if self.config["schema_version"] != SCHEMA_VERSION:
            raise MathSkillError("Unsupported project schema; preserve data and migrate explicitly")
        if self.config["network_policy"] != "local_only":
            raise MathSkillError("Only local_only runtime network policy is supported")
        for folder in ("sources", "catalog", "data", "runs"):
            self.path(folder)

    def read_settings(self) -> dict:
        settings = read_json(self.path("mathskill.json"))
        if not isinstance(settings, dict) or None in (settings.get("schema_version"), settings.get("network_policy")):
            raise MathSkillError("it is incomplete")
        return settings

    @classmethod
    def init(cls, root: str | Path, *, create_root: bool = True) -> "Project":
        """Make a library in a folder, or open the one that is there.

        Only who was asked for a library at this place creates the folder itself: one that was
        moved away, or is on a disk that is not connected, must not come back empty.
        """
        root = Path(root).expanduser().resolve()
        if create_root:
            root.mkdir(parents=True, exist_ok=True)
        temporary = cls.__new__(cls)
        temporary.root = root
        temporary.require_folder()
        config_path = temporary.path("mathskill.json")
        if config_path.exists():  # written last, so the project is complete
            return cls(root)
        with temporary.lock():
            if config_path.exists():
                return cls(root)
            for folder in (
                "sources",
                "catalog/documents",
                "catalog/blocks",
                "catalog/sections",
                "catalog/conventions",
                "catalog/method-cards",
                "catalog/radar",
                "catalog/reviews",
                "catalog/embedding-profiles",
                "data",
                "runs",
            ):
                temporary.path(folder).mkdir(parents=True, exist_ok=True)
            atomic_json(config_path, SETTINGS)
        return cls(root)

    def path(self, relative: str | Path, must_exist: bool = False) -> Path:
        raw = str(relative)
        windows = PureWindowsPath(raw)
        if not raw or windows.is_absolute() or windows.drive or windows.root or Path(raw).is_absolute() or ":" in raw:
            raise MathSkillError("Path must be relative to the selected project")
        normalized = raw.replace("\\", "/")
        parts = normalized.split("/")
        if any(p in ("..", "") for p in parts) or any(p.rstrip(" .") != p for p in parts if p != "."):
            raise MathSkillError("Unsafe relative path")
        path = self.root.joinpath(*parts)
        resolved = path.resolve()
        if not resolved.is_relative_to(self.root):
            raise MathSkillError("Path or link escapes project root")
        if must_exist and not resolved.exists():
            self.require_folder()
            raise MathSkillError(f"Project file does not exist: {raw}")
        return resolved

    def require_folder(self) -> None:
        if not self.root.is_dir():
            raise MathSkillError(f"The library folder does not exist: {self.root}")

    def make_folder(self, folder: Path) -> None:
        """Make a folder of the project, but not the project itself: it may have been moved away."""
        made = self.root
        for part in folder.relative_to(self.root).parts:
            made /= part
            made.mkdir(exist_ok=True)

    def cannot_write(self, reason: str) -> MathSkillError:
        """Say what keeps the library from being written. The next write finishes or undoes one that was cut short."""
        return MathSkillError(
            f"Cannot write to the library folder {self.root}: {reason}. Nothing of the library was lost"
        )

    @contextmanager
    def lock(self, name: str = ".mathskill.lock") -> Iterator[None]:
        """Hold the lock for writing; a thread that holds it already can take it again."""
        self.require_folder()  # which the lock would make
        file_lock = FileLock(str(self.path(name)), timeout=LOCK_TIMEOUT_SECONDS, is_singleton=True)
        try:
            file_lock.acquire()
        except Timeout:
            raise MathSkillError(
                "The library is busy: another task or window is still changing it. Try again in a moment"
            ) from None
        except OSError as exc:
            if exc.errno not in (errno.EACCES, errno.EROFS):
                raise
            raise self.cannot_write("Permission denied") from exc
        try:
            yield
        finally:
            file_lock.release()
