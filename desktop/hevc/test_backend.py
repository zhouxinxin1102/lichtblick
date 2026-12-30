# SPDX-License-Identifier: MPL-2.0
"""Exercise the actual helper protocol on CPU-only or GPU-enabled hosts."""
import argparse
import os
import struct
import subprocess


def run(helper, mode, packets, expected):
    env = dict(os.environ, LICHTBLICK_HEVC_PROFILE="1")
    if mode is None:
        env.pop("LICHTBLICK_HEVC_BACKEND", None)
    else:
        env["LICHTBLICK_HEVC_BACKEND"] = mode
    result = subprocess.run([helper], env=env, input=packets, capture_output=True, timeout=15)
    marker = f"HEVC backend={expected}".encode()
    if result.returncode or marker not in result.stderr.splitlines():
        raise RuntimeError(f"{mode}: expected {expected}, got {result.stderr!r}")
    return result.stdout


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("helper")
    parser.add_argument("--expect", choices=["cpu", "nvdec", "vaapi"], default="cpu")
    args = parser.parse_args()
    stream = subprocess.check_output([
        "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30",
        "-frames:v", "12", "-c:v", "libx265", "-preset", "ultrafast",
        "-x265-params", "aud=1:bframes=0:pools=none:frame-threads=1:log-level=error",
        "-f", "hevc", "pipe:1",
    ])
    delimiter = bytes.fromhex("000000014601")
    units = stream.split(delimiter)
    if units[0] or len(units) != 13:
        raise ValueError("Invalid fixture")
    packets = b"".join(struct.pack("<I", len(unit) + len(delimiter)) + delimiter + unit
                       for unit in units[1:])
    reference = run(args.helper, None, packets, "cpu")
    stride = 8 + 320 * 180 * 4
    if len(reference) != 12 * stride or any(
        struct.unpack_from("<II", reference, i * stride) != (320, 180) for i in range(12)
    ):
        raise ValueError("Unexpected frame count or geometry")
    modes = ["auto", "nvdec", "vaapi"] if args.expect == "cpu" else [args.expect]
    for mode in modes:
        if run(args.helper, mode, packets, args.expect) != reference:
            raise ValueError(f"{mode}: decoded output differs from CPU")
        print(f"{mode} -> {args.expect}: 12 frames match")


if __name__ == "__main__":
    main()
