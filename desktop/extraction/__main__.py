"""只处理调用方已授权的本地文件，标准输入只接收任务元数据。"""

import argparse
import json
import os
import sys
import time
from pathlib import Path

import psutil


def main():
    started = time.perf_counter()
    start_cpu = time.process_time()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--models", type=Path)
    parser.add_argument("--threads", type=int, choices=(1, 2), default=2)
    parser.add_argument("--manifest", action="store_true")
    parser.add_argument("paths", type=Path, nargs="+")
    args = parser.parse_args()
    os.environ.update(
        OPENCV_OPENCL_RUNTIME="disabled",
        CUDA_VISIBLE_DEVICES="-1",
        OMP_NUM_THREADS=str(args.threads),
        OPENBLAS_NUM_THREADS="1",
    )
    proc = psutil.Process()
    if hasattr(proc, "cpu_affinity"):
        ids = proc.cpu_affinity()
        proc.cpu_affinity((ids[::2] + ids[1::2])[: args.threads])
    import cv2 as cv

    cv.setNumThreads(args.threads)
    cv.ocl.setUseOpenCL(False)
    from .pipeline import execute
    from .source import Reject

    try:
        if args.manifest:
            job = json.loads(sys.stdin.buffer.read(131073).decode("utf-8-sig"))
            if not isinstance(job, dict):
                raise Reject("manifest")
        else:
            job = {"items": [{} for _ in args.paths]}
        report = execute(job, args.paths, args.output, args.models, args.threads)
    except (ValueError, TypeError, OSError, cv.error, MemoryError) as exc:
        reason = str(exc) if isinstance(exc, Reject) else type(exc).__name__
        print(json.dumps({"error": reason}), file=sys.stderr)
        return 2
    mem = proc.memory_info()
    wall = time.perf_counter() - started
    print(
        json.dumps(
            {
                "groups": [g["status"] for g in report["groups"]],
                "excluded": len(report["excluded"]),
                "engine": report["engine"],
                "threads": args.threads,
                "total_seconds": round(wall, 3),
                "avg_cores": round((time.process_time() - start_cpu) / wall, 3),
                "peak_rss_mib": round(mem.peak_wset / 1048576, 2)
                if hasattr(mem, "peak_wset")
                else None,
                "peak_commit_mib": round(mem.peak_pagefile / 1048576, 2)
                if hasattr(mem, "peak_pagefile")
                else None,
            }
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
