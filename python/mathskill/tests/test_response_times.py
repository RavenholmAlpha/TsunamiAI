"""Bounds on how long the kernel lets a request wait.

They are loose, but a machine that is busy with other work can still break one: run this file alone then.
"""

from __future__ import annotations

import os
import sys
import time

from test_background_tasks import Sidecar, sidecar, write_papers  # noqa: F401

# Seen beside the import below, of 6 to 9 s, on a machine with other work: 1.3 s at most.
# Windows CI runners have slower virtual disk I/O (import ~30-55 s), so allow a wider cap
# there while still requiring waits to stay well below half the import duration.
MAX_WAIT_SECONDS = (
    20.0
    if sys.platform == "win32" and os.environ.get("CI")
    else (10.0 if sys.platform == "win32" else 5.0)
)


def test_requests_wait_only_briefly_while_many_papers_are_imported(sidecar: Sidecar, tmp_path):
    papers = write_papers(tmp_path / "papers", 240)
    started = time.monotonic()
    job = sidecar.call("job_submit", kind="batch_ingest", sources=[str(papers)])
    waits: list[float] = []

    def use_library(update: dict) -> None:
        if update["status"] == "running":
            for method, params in (("documents", {}), ("search", {"query": "Hankel"}), ("kb_stats", {})):
                asked = time.monotonic()
                sidecar.call(method, **params)
                waits.append(time.monotonic() - asked)

    finished = sidecar.wait_for_job(job["job_id"], use_library)
    elapsed = time.monotonic() - started

    assert finished["status"] == "succeeded" and finished["result"]["ingested_count"] == 240
    assert len(waits) >= 9, "the import was over before the library was used beside it"
    assert max(waits) < MAX_WAIT_SECONDS and max(waits) < elapsed / 2, (
        f"import took {elapsed:.1f} s, waits {sorted(waits)[-3:]}"
    )
