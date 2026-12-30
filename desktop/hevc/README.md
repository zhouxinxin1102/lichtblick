# Desktop media

Use the folder button in the desktop AppBar to select a directory. Expand a subdirectory and double-click an MCAP file or press Enter. The main process keeps one read-only directory grant per window. Choosing another folder replaces it. Navigation and closing the window revoke it. The renderer receives a random identifier and names relative to that root. Symbolic links are excluded. The Web application does not load native modules.

## HEVC software fallback

For H.265 the desktop player probes WebCodecs and tries FFmpeg if the profile is unavailable or configuration fails. The AppBar shows the active backend. Hover for details. Each software stream uses one child process. The helper accepts one normalized Annex B access unit at a time and returns RGBA pixels over pipes. The player supplies the original relative microsecond timestamp. Seeking discards the session and replays dependencies from the keyframe. The supported input matches the existing low-delay I/P path. B frames are unsupported. Limits are 16 streams per window, 16 MiB per access unit, 4096 × 2304 output and a five-second timeout per request. There is no hardware acceleration in the helper.

## Build and distribution

The reference build targets Linux x64. Linux arm64 uses the same native build script and requires testing on that target. Build on a system with a glibc version no newer than the oldest supported client. Install a C toolchain, make, curl, xz, tar and sha256sum. Run `desktop/hevc/build.sh` from the repository root before desktop development. Native Linux packaging builds the helper if absent. For a cross-build, prepare `desktop/hevc/dist/linux-<arch>` on a matching machine and copy the directory before packaging. Rebuild after changing source or FFmpeg versions. Windows and macOS packages do not ship this Linux helper.

The script verifies the pinned Debian FFmpeg 7.1.5 upstream archive and builds shared libavcodec, libavutil and libswscale. Only the HEVC decoder is enabled. Programs, networking, external library autodetection, GPL and nonfree components are disabled. The test encoder is separate. The package includes the unmodified source archive, configuration, helper source, build scripts and LGPL notices in resources/hevc. The libraries are replaceable alongside the executable. Review FFmpeg LGPL obligations and HEVC patent licensing for the intended markets before redistribution. No patent license is supplied.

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
