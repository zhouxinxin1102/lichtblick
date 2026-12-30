# Desktop media

Use the folder button in the desktop AppBar to select a directory. Expand a subdirectory and double-click an MCAP file or press Enter. The main process keeps one read-only directory grant per window. Choosing another folder replaces it. Navigation and closing the window revoke it. The renderer receives a random identifier and names relative to that root. Symbolic links are excluded. The Web application does not load native modules.

## HEVC software fallback

For H.265 the desktop player probes WebCodecs and tries FFmpeg if the profile is unavailable or configuration fails. The AppBar shows the active backend. Hover for details. Each FFmpeg stream uses one child process. The helper accepts one normalized Annex B access unit at a time and returns RGBA pixels over pipes. The player supplies the original relative microsecond timestamp. Seeking discards the session and replays dependencies from the keyframe. The supported input matches the existing low-delay I/P path. B frames are unsupported. Limits are 16 streams per window, 16 MiB per access unit, 4096 × 2304 output and a five-second timeout per request. Hardware acceleration is experimental and disabled by default.

## Build and distribution

The reference build targets Linux x64. Linux arm64 uses the same native build script and requires testing on that target. Build on a system with a glibc version no newer than the oldest supported client. Install a C toolchain, make, curl, xz, tar and sha256sum. Run `desktop/hevc/build.sh` from the repository root before desktop development. Native Linux packaging builds the helper if absent. For a cross-build, prepare `desktop/hevc/dist/linux-<arch>` on a matching machine and copy the directory before packaging. Rebuild after changing source or FFmpeg versions. Windows and macOS packages do not ship this Linux helper.

The script verifies the pinned Debian FFmpeg 7.1.5 upstream archive and builds shared libavcodec, libavutil and libswscale. Only HEVC decoding is enabled. Programs, networking, external library autodetection, GPL and nonfree components are disabled. The test encoder is separate. The package includes the unmodified source archive, configuration, helper source, build scripts and LGPL notices in resources/hevc. The libraries are replaceable alongside the executable. Review FFmpeg LGPL obligations and HEVC patent licensing for the intended markets before redistribution. No patent license is supplied.

## Reproduce the packaged test

With the workspace dependencies installed, build the production desktop application and package for Linux x64 using the repository's Yarn wrapper. The fixture generator requires a system FFmpeg with libx265. Run the test only against a trusted local build in an isolated test environment.

```sh
./ci/yarn-cloud.sh desktop:build:prod
./ci/yarn-cloud.sh package --linux dir --x64
node desktop/hevc/fixture.cjs /tmp/desktop-hevc.mcap
node desktop/hevc/smoke.cjs dist/linux-unpacked/lichtblick /tmp/desktop-hevc.mcap
```

The test requires an X display (use xvfb-run -a on a headless host) and forces the unsupported-profile branch in a packaged Electron renderer. It uses the shared ImageRenderable with Image and 3D settings and compares timestamps and pixel hashes before and after seeks. It exercises the real preload, IPC, child process and native libraries. It does not evaluate visual appearance.

## Compare Linux x64 software decoding builds

Install NASM 2.16 or later for x86 assembly acceleration. Without NASM the build
uses portable code. Rebuild before packaging because packaging reuses existing
helpers. The decoder uses FFmpeg runtime CPU dispatch. Color conversion keeps
the portable path for consistent RGBA rounding. The CPU flag override assumes
a dedicated single-threaded helper and must be revisited before adding threads.

Run from desktop/hevc with Python 3 and a system FFmpeg with libx265.
Keep each executable with its corresponding shared libraries.

```sh
baseline=$(mktemp -d)
HEVC_PORTABLE=1 ./build.sh
cp -a dist/linux-x64 "$baseline/"
./build.sh
python3 benchmark.py "$baseline/linux-x64/decoder" dist/linux-x64/decoder
```

The benchmark encodes one synthetic 100-frame 1080p I/P stream, compares all
RGBA hashes and excludes 10 warmup frames from timings. It sets
LICHTBLICK_HEVC_PROFILE to print mean decode and conversion times on stderr
at helper exit. Round trips include pipe transport and Python reads, exclude
hashing, and do not measure Electron IPC, rendering or playback FPS.

## Experimental Linux hardware decoding

Both build and runtime selection are opt-in. The default package keeps its
existing dependencies and CPU path. WebCodecs still has priority. On a Linux
x64 build host with pkg-config, enable one or both options:

- HEVC_NVDEC=1 requires ffnvcodec headers (tested with nv-codec-headers
  n12.1.14.0). The target needs a compatible NVIDIA driver for CUDA/NVDEC.
- HEVC_VAAPI=1 requires libva-dev including libva-drm. Install the linked
  libva runtime libraries on the target even when running CPU mode. Missing
  linked libraries prevent startup and cannot be handled by decoder fallback.
  Decoding requires a working VA driver and access to a render node.

Run from desktop/hevc. Retain the output directory including the libraries.
Review driver and dependency licensing before distributing a custom build.

```sh
HEVC_NVDEC=1 HEVC_VAAPI=1 ./build.sh
helper=dist/linux-x64/decoder
# On a host without GPU devices, require all modes to fall back to CPU.
python3 test_backend.py "$helper"
# On the target, require actual hardware use and compare against CPU.
python3 test_backend.py "$helper" --expect nvdec
# Use vaapi instead for a VA-API target.
LICHTBLICK_HEVC_BACKEND=nvdec python3 benchmark.py "$helper"
```

Set LICHTBLICK_HEVC_BACKEND when starting the desktop client or helper.
The default is cpu. auto tries NVDEC, then VA-API, then CPU. Selecting nvdec
or vaapi tries only that accelerator before CPU. Device creation, decoder
initialization, and first-frame decode/download failures retry the same
compressed access unit. A later failure ends the session because a P frame
requires prior references. Restart playback from a keyframe in CPU mode
after device loss. The pipe still carries RGBA. The benchmark reports the
actual backend on stderr and counts GPU download in decode time. Check this
marker before comparing performance.

## Experimental Linux YUV transport

Rebuild the helper and desktop client together. Set LICHTBLICK_HEVC_TRANSPORT
before starting the client. This affects FFmpeg sessions only.

- Unset or rgba keeps the original RGBA pipe.
- yuv sends tightly packed I420 or NV12 through the pipe.
- shm uses one private unlinked /dev/shm file per session for YUV on Linux.
  If allocation or mapping fails the helper sends the frame through the pipe.

Even-sized limited-range 8-bit 4:2:0 frames with BT.709 or BT.601 matrices
are eligible. Unspecified matrix defaults to SMPTE 170M. Other formats,
including full range and 10-bit frames, retain the RGBA path. The renderer
constructs a VideoFrame with the original timestamp. Chromium performs color
conversion, so displayed RGB rounding can differ from libswscale.

The helper writes one frame into inherited fd 3 before publishing the header.
The main process reads a snapshot asynchronously before allowing the next
request. The slot grows to the largest YUV frame in that session (13.5 MiB
maximum) and is released on close. Renderer IPC still copies the snapshot.
The eight-byte little-endian response contains uint16 width, uint16 flags and
uint32 height. Flag bits 0–1 select RGBA (0), I420 (1) or NV12 (2). Bit 2
selects BT.709 and bit 3 indicates the shared slot instead of pipe payload.

Run from the repository root with Node 24, writable /dev/shm and system FFmpeg:

```sh
node desktop/hevc/transport.cjs desktop/hevc/dist/linux-x64/decoder
```

This checks independent streams, backpressure, cancellation, slot release
and I420 bytes against system FFmpeg. Use test_backend.py separately for
hardware availability. NV12 needs a compatible device for end-to-end testing.
