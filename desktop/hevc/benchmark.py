# SPDX-License-Identifier: MPL-2.0
"""Compare persistent HEVC helpers over the same low-delay stream."""
import argparse
import hashlib
import math
import os
import statistics
import struct
import subprocess
import time


def fixture():
    stream = subprocess.check_output([
        "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=1920x1080:r=30",
        "-frames:v", "100", "-c:v", "libx265", "-preset", "ultrafast",
        "-x265-params", "aud=1:bframes=0:keyint=30:scenecut=0:repeat-headers=1:"
        "pools=none:frame-threads=1:log-level=error", "-f", "hevc", "pipe:1",
    ])
    delimiter = bytes.fromhex("000000014601")
    units = stream.split(delimiter)
    if units[0] or len(units) != 101:
        raise ValueError("Expected 100 HEVC access units with AUD")
    return [delimiter + unit for unit in units[1:]]


def measure(path, frames):
    samples, hashes = [], []
    env = dict(os.environ, LICHTBLICK_HEVC_PROFILE="1")
    with subprocess.Popen([path], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env) as proc:
        for index, frame in enumerate(frames):
            start = time.perf_counter_ns()
            proc.stdin.write(struct.pack("<I", len(frame)) + frame)
            proc.stdin.flush()
            if proc.stdout.read(8) != struct.pack("<II", 1920, 1080):
                raise ValueError(f"Bad response at frame {index}")
            pixels = proc.stdout.read(1920 * 1080 * 4)
            elapsed = (time.perf_counter_ns() - start) / 1e6
            if len(pixels) != 1920 * 1080 * 4:
                raise ValueError(f"Truncated frame {index}")
            if index >= 10:
                samples.append(elapsed)
            hashes.append(hashlib.sha256(pixels).digest())
        proc.stdin.close()
        if proc.wait() != 0:
            raise RuntimeError(f"{path} failed")
    p95 = sorted(samples)[math.ceil(len(samples) * 0.95) - 1]
    print(f"{path} round trip ms: median={statistics.median(samples):.2f} p95={p95:.2f}")
    return hashes


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("helpers", nargs="+")
    args = parser.parse_args()
    frames = fixture()
    reference = measure(args.helpers[0], frames)
    for helper in args.helpers[1:]:
        result = measure(helper, frames)
        for i, (expected, actual) in enumerate(zip(reference, result)):
            if actual != expected:
                raise ValueError(f"{helper} RGBA mismatch at frame {i}")
        print(f"All {len(result)} RGBA frames match")
