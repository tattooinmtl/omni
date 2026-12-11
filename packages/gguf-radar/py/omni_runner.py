"""Omni's launcher for GGUF Radar: one job per process, bounded memory, JSON out.

Omni runs this as `python -E -B omni_runner.py` with the job as JSON on stdin
(no temp file); the script's folder
(Omni's own copy of gguf_radar) is first on sys.path, never the folder being
scanned. It prints exactly one JSON object on stdout and exits:

  0  the job finished (the verdict is in the JSON)
  3  the memory cap was hit: the job was stopped
  4  bad job / Python too old / numpy or jinja2 missing

Jobs:
  {"mode": "list", "target": "<folder>"}            files a folder scan would cover
  {"mode": "scan", "target": "<file|owner/repo>"}   one file, or one Hugging Face repo
  {"mode": "sanitize", "input": "...", "output": "..."}
  {"mode": "compare", "target": "...", "base": "owner/repo" | null}
plus "maxMemoryMB" (default 512), "chunkMB" (default 16), "timeout" (network, s).

Nothing is written to disk except the sanitize output, which Omni names
<output>.partial and renames only when this process exits 0.
"""

from __future__ import annotations

import json
import os
import sys
import threading
import time

# Before numpy loads: its math library (OpenBLAS/MKL) otherwise reserves a
# buffer per CPU thread, ~500 MB on a 16-thread CPU, that the scan never uses.
for _var in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS", "NUMEXPR_NUM_THREADS"):
    os.environ[_var] = "1"

MB = 1024 * 1024


def emit(obj: dict, code: int = 0) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=True) + "\n")
    sys.stdout.flush()
    os._exit(code)  # no cleanup handlers: the memory goes back to the OS right away


# ---- memory ------------------------------------------------------------------

def _rss_windows() -> int:
    import ctypes
    from ctypes import wintypes

    class PMC(ctypes.Structure):
        _fields_ = [
            ("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
            ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
            ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
            ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
            ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t),
            ("PrivateUsage", ctypes.c_size_t),
        ]

    pmc = PMC()
    pmc.cb = ctypes.sizeof(PMC)
    k32 = ctypes.WinDLL("kernel32")
    psapi = ctypes.WinDLL("psapi")
    k32.GetCurrentProcess.restype = wintypes.HANDLE
    psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(PMC), wintypes.DWORD]
    if not psapi.GetProcessMemoryInfo(k32.GetCurrentProcess(), ctypes.byref(pmc), pmc.cb):
        return 0
    # Private bytes: what this process allocated itself. File pages the OS
    # caches while reading the model are not ours and are not counted.
    return max(int(pmc.PrivateUsage), int(pmc.WorkingSetSize) // 4)


def _rss_proc() -> int:
    with open("/proc/self/status", "rb") as f:
        for line in f:
            if line.startswith(b"VmRSS:"):
                return int(line.split()[1]) * 1024
    return 0


def _rss_peak() -> int:
    import resource

    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return peak if sys.platform == "darwin" else peak * 1024


def memory_used() -> int:
    try:
        if os.name == "nt":
            return _rss_windows()
        if os.path.exists("/proc/self/status"):  # Linux, Termux
            return _rss_proc()
        return _rss_peak()
    except Exception:
        return 0


def start_watchdog(cap_mb: int) -> dict:
    stats = {"peak": 0}
    cap = cap_mb * MB

    def watch() -> None:
        while True:
            used = memory_used()
            if used > stats["peak"]:
                stats["peak"] = used
            if used > cap:
                emit({
                    "ok": False, "kind": "memory",
                    "error": f"stopped: the scan needed more than its {cap_mb} MB memory cap",
                    "peakMB": round(used / MB),
                }, 3)
            time.sleep(0.2)

    threading.Thread(target=watch, daemon=True).start()
    return stats


# ---- jobs ----------------------------------------------------------------------

def load_radar(chunk_mb: int):
    import gguf_radar.cdr as cdr
    import gguf_radar.parser as parser

    chunk = max(1, int(chunk_mb)) * MB
    # Read the weights in smaller pieces than GGUF Radar's 64 MB default. The
    # function default was bound when parser.py loaded, so set it there too.
    parser.ZERO_SCALE_CHUNK_BYTES = chunk
    cdr.ZERO_SCALE_CHUNK_BYTES = chunk
    d = parser.scan_dead_blocks.__defaults__
    if d and len(d) == 2:
        parser.scan_dead_blocks.__defaults__ = (d[0], chunk)
    import gguf_radar

    return gguf_radar


def job_list(target: str) -> dict:
    from pathlib import Path

    from gguf_radar.hf_scanner import ADDITIONAL_TEMPLATES_DIR, TEMPLATE_FILES, additional_template_files

    p = Path(target)
    found = sorted(p.rglob("*.gguf")) + sorted(f for n in TEMPLATE_FILES for f in p.rglob(n))
    cut = 0
    for folder in sorted(d for d in p.rglob(ADDITIONAL_TEMPLATES_DIR) if d.is_dir()):
        names = [f"{ADDITIONAL_TEMPLATES_DIR}/{f.name}" for f in folder.glob("*.jinja") if f.is_file()]
        files, n_cut = additional_template_files(names)
        found += [folder / n.split("/", 1)[1] for n in files]
        cut += n_cut
    files = [str(f) for f in dict.fromkeys(found) if f.is_file()]
    return {"ok": True, "files": files, "templatesLeftOut": cut}


IDENTITY_KEYS = {
    "general.name": "name", "general.basename": "basename", "general.finetune": "finetune",
    "general.size_label": "size", "general.architecture": "architecture", "general.organization": "organization",
    "general.source.url": "sourceUrl", "general.source.huggingface.repository": "sourceRepo",
    "general.base_model.0.name": "baseModel", "general.base_model.0.repo_url": "baseModelUrl",
}


def identity(p) -> dict:
    """What the model says about itself (header only), to search the web for it."""
    from gguf_radar.parser import parse_gguf_file

    out = {"file": p.name}
    try:
        kv = parse_gguf_file(p, inspect_slack=False, inspect_dead_blocks=False).get_kv_dict_last_wins()
        for key, name in IDENTITY_KEYS.items():
            v = kv.get(key)
            if isinstance(v, str) and v.strip():
                out[name] = v.strip()[:200]
    except Exception:
        pass
    return out


def job_scan(target: str, timeout: int) -> dict:
    from dataclasses import asdict
    from pathlib import Path

    from gguf_radar.hf_scanner import (
        ADDITIONAL_TEMPLATES_DIR, TEMPLATE_FILES, scan_hf_target, scan_local_gguf, scan_local_template_file,
    )

    p = Path(target)
    if p.is_file():
        is_template = p.name in TEMPLATE_FILES or (p.parent.name == ADDITIONAL_TEMPLATES_DIR and p.name.endswith(".jinja"))
        f = scan_local_template_file(p) if is_template else scan_local_gguf(p)
        out = {"ok": True, "target": str(p), "verdict": f.verdict, "files": [asdict(f)], "error": f.error}
        if f.verdict != "CLEAN" and not is_template:
            out["identity"] = identity(p)
        return out
    # No token: Omni never sends the user's Hugging Face credentials.
    r = scan_hf_target(target, token=None, max_files_per_repo=None, timeout=timeout)
    return {"ok": True, "target": target, "repo": r.repo_id, "verdict": r.verdict,
            "files": [asdict(f) for f in r.files], "notScanned": r.files_not_scanned, "error": r.error}


def job_sanitize(inp: str, out: str) -> dict:
    from dataclasses import asdict

    from gguf_radar.cdr import sanitize_gguf_file

    return {"ok": True, "result": asdict(sanitize_gguf_file(inp, out))}


def job_compare(target: str, base: str | None, timeout: int) -> dict:
    from dataclasses import asdict

    from gguf_radar.compare_template import compare_target, make_hub_client

    return {"ok": True, "result": asdict(compare_target(target, base, make_hub_client(None, timeout)))}


def main() -> None:
    if sys.version_info < (3, 10):
        emit({"ok": False, "kind": "python", "error": f"Python {sys.version.split()[0]} is too old (3.10+ needed)"}, 4)
    try:
        if len(sys.argv) > 1:
            with open(sys.argv[1], encoding="utf-8") as f:
                job = json.load(f)
        else:
            job = json.loads(sys.stdin.read())
    except Exception as exc:
        emit({"ok": False, "kind": "job", "error": f"bad job: {exc}"}, 4)
    stats = start_watchdog(int(job.get("maxMemoryMB") or 512))
    try:
        load_radar(int(job.get("chunkMB") or 16))
    except ImportError as exc:
        emit({"ok": False, "kind": "deps", "error": f"missing Python package: {exc.name or exc}"}, 4)
    timeout = int(job.get("timeout") or 30)
    mode = job.get("mode")
    try:
        if mode == "list":
            out = job_list(job["target"])
        elif mode == "scan":
            out = job_scan(job["target"], timeout)
        elif mode == "sanitize":
            out = job_sanitize(job["input"], job["output"])
        elif mode == "compare":
            out = job_compare(job["target"], job.get("base"), timeout)
        else:
            emit({"ok": False, "kind": "job", "error": f"unknown mode {mode!r}"}, 4)
    except MemoryError:
        emit({"ok": False, "kind": "memory", "error": "stopped: out of memory"}, 3)
    except Exception as exc:
        emit({"ok": False, "kind": "failed", "error": f"{type(exc).__name__}: {exc}"}, 0)
    out["peakMB"] = round(max(stats["peak"], memory_used()) / MB)
    emit(out, 0)


if __name__ == "__main__":
    main()
