# Apollo Record NativePlayer

## Windows x64

Open **Actions → Windows NativePlayer** and select a successful develop run,
or use **Run workflow** on the desired branch. Download the
`lichtblick-windows-x64` artifact within 14 days and extract the unsigned NSIS
installer. The workflow silently installs it on a Windows runner and tests
Apollo playback and shutdown before upload. This does not publish a release.

For local builds use Git, Node.js 24, Visual Studio 2022 Build Tools with
Desktop development with C++ and Windows SDK, and stable Rust MSVC (1.89+).
Run in PowerShell from the repository root on x64 Windows.

```powershell
rustup default stable-x86_64-pc-windows-msvc
corepack enable yarn
yarn install --immutable
yarn desktop:build:prod
yarn package:win nsis --x64
```

The installer is under `dist`. Windows video decoding still uses WebCodecs.
Release and prerelease jobs obtain per-architecture players from
`native-release.yml` before packaging on macOS.

## Linux x64 build

Use Node.js 24 with Corepack, Rust 1.89 or newer with Cargo, Git, Bash,
a C compiler, make, pkg-config, curl and xz. NASM is optional for the HEVC
helper. The first build needs access to npm, crates.io, GitHub, Electron and
Debian's FFmpeg source archive. Run from the repository root.

```sh
bash desktop/native/linux.sh
./dist/linux-unpacked/lichtblick
```

The script installs locked dependencies, builds the Rust helper, type-checks
the desktop application and runs the production webpack compilers sequentially
without source maps. It packages an unpacked desktop application. Keep the
whole linux-unpacked directory together. Pass electron-builder arguments after
the script name to change the output directory or use a local Electron cache.

The regular desktop build and serve scripts also build the helper. Packaging
copies the executable, LICENSE and NOTICE into resources/native. Cross-builds
must supply a matching desktop/native/dist/<platform>-<arch> directory.
Linux and Windows x64 have been exercised for desktop playback.

## Playback

Use the desktop folder browser or drop local .record files and numbered
segments together. Try the checked-in sample at
`packages/suite-base/src/players/IterablePlayer/Record/demo.record`.
The desktop Record factory uses a Rust child per session. The preload bridge
gets local paths from Electron File objects. A synthetic in-memory File has
no path and cannot be opened this way. The Web player keeps its WASM reader.
MCAP playback is unchanged.

Rust owns the playhead, subscription set, segment indexes, one-chunk read-ahead
and LRU cache. The renderer pulls an update after the previous listener
finishes. Each update advances at most 100 ms of log time, so slow consumers
can reduce effective playback speed. Seek returns the latest message per
subscribed topic. Range queries do not move the playhead. The renderer gets
cache time ranges, byte counts and decoded messages, without a BlockLoader
history cache. Panels and extensions may retain their own messages. Historical
panels relying exclusively on messageCache need separate adaptation.

The stdin protocol uses one JSON command per line. Each stdout response has
a little-endian u32 payload length, a little-endian u32 JSON length, JSON,
and a binary tail for bytes fields and descriptors. 64-bit integers are restored
as BigInt. Rust uses prost-reflect and the embedded channel descriptors.
NativePlayer.getRawBatchIterator returns the original serialized Protobuf
payload as a Uint8Array. It uses the same range queries and cache as the
decoded iterator, with format set to protobuf. Raw reads skip reflection.
A failed history query does not terminate playback. On loss of the playback
transport, the renderer attempts one restart per player, restoring subscriptions,
time and speed. In-flight reads finish before the next request. Superseded
seek replies are discarded before unpacking.

On Linux, Electron passes a private unlinked tmpfs file as fd 3 (slot v1).
For packets of at least 64 KiB the high bit of the stdout length indicates
that the remaining packet is in the slot at offset zero. The main process
takes a snapshot before sending the next command. Each session has one
slot of at most 128 MiB. Small packets, unavailable slots, write failures
and other platforms use the pipe. Set LICHTBLICK_RECORD_TRANSPORT=pipe to
disable the slot. The renderer still receives a copy over Electron IPC.

For playback packets up to 16 MiB, the main process can retain the latest
snapshot. Unmodified binary fields of at least 4 KiB can reference that
snapshot by session, random token and byte range for FFmpeg fallback.
If the snapshot expires or a converter creates a new array, the ordinary
compressed bytes are sent instead. This does not change WebCodecs priority
or introduce ahead-of-time GOP decoding.

Only uncompressed Cyber Record is supported. Input chunks are limited to
256 MiB and response packets to 128 MiB. The cache targets 128 MiB of raw
message storage. A single oversized chunk can exceed the target. Decoding,
indexes, IPC and renderer allocations are additional. Channels with unreadable
descriptors are skipped with warnings.

## Tests

```sh
cargo test --release --locked --manifest-path desktop/native/Cargo.toml
node desktop/native/transport.cjs
# Linux with writable /dev/shm, a local HEVC helper and ffmpeg with libx265
node desktop/native/transport.cjs --hevc
node desktop/native/smoke.cjs dist/linux-unpacked/lichtblick
```

The smoke test needs a display and a trusted local build. It injects a test
instance of the renderer adapter into Electron and exercises the packaged
preload, main IPC and Rust executable.
