# Apollo Record NativePlayer

## Windows x64

Open **Actions → Windows NativePlayer** and select a successful develop run,
or use **Run workflow** on the desired branch. Download the
`lichtblick-windows-x64` artifact within 14 days and extract the unsigned NSIS
installer. The workflow silently installs it on a Windows runner and tests
Apollo playback and shutdown before upload. This does not publish a release.

For built-in panels, extensions or business logic, edit the TypeScript source
and build the desktop client as usual. No separate extension file or Rust
toolchain is required. Install Git and Node.js 24 with Corepack. Recent
Windows versions include curl.exe and tar.exe. Run in PowerShell from the
repository root on x64 Windows.

```powershell
corepack enable yarn
yarn install --immutable
yarn desktop:installer:win
```

For subsequent changes to built-in plugins, rerun `yarn desktop:installer:win`.
The installer is under `dist`. Windows video decoding uses WebCodecs.

## Building with precompiled modules

Dev, production, serve and packaging use the version and SHA-256 digests in
`desktop/native/prebuilt.json`. The first build downloads the host package
from GitHub Releases. Packaging checks the target platform separately, so a
cross-build or universal package may download additional architectures.
Use `yarn desktop:prepare:native` to populate the cache ahead of time. Supply
a target such as `win32-x64` to prefetch for a different platform.

The cache lives under `~/.cache/lichtblick/native`. Verified archives are
reused across checkouts. For offline native preparation set
`LICHTBLICK_NATIVE_ARCHIVE_DIR` to a directory containing the pinned
`<platform>-<arch>.tar.gz` files. Yarn and Electron have separate caches.
A missing or invalid archive never triggers a local compiler.

Linux packages include the HEVC helper, shared libraries, FFmpeg source
and notices. Use Node.js 24, Git, curl and tar. For a memory-constrained
Linux x64 build run `bash desktop/native/linux.sh` and launch
`./dist/linux-unpacked/lichtblick`. Keep the whole directory together.

## Native development and publishing

Only engine maintainers need Rust 1.89+ and a native linker. On Windows use
the MSVC toolchain with Visual Studio Build Tools and the Windows SDK.
Run `yarn desktop:build:native` to rebuild the host player and Windows
mapping reader. On Linux also build `desktop/hevc/build.sh` or prepare the
pinned HEVC helper before rebuilding the player. Set
`LICHTBLICK_NATIVE_SOURCE=1` for subsequent dev, build and packaging commands
in the same shell to use these local outputs. Without this setting the pinned
files will be restored. Local mode requires every target to be present.

For a new engine version, run **Publish desktop native modules** on the
reviewed source commit with a fresh `native-vX.Y.Z` tag. The workflow tests
and builds six platform/architecture combinations and publishes a dedicated
prerelease. Check the source commit and SHA256SUMS in the release. Then run
`node desktop/native/pin.cjs native-vX.Y.Z` with GitHub CLI and commit the
updated lock file. Client releases use the pinned version until explicitly
updated. Test preparation with `node --test desktop/native/verify-prepare.cjs`.

## Playback

Use the desktop folder browser or drop local .record files and numbered
segments together. Try the checked-in sample at
`packages/suite-base/src/players/IterablePlayer/Record/demo.record`.
The desktop Record factory uses a Rust child per session. The preload bridge
gets local paths from Electron File objects. A synthetic in-memory File has
no path and cannot be opened this way. The Web player keeps its WASM reader.
MCAP playback is unchanged.

Rust owns the playhead, subscription set, segment indexes, one-chunk read-ahead
and LRU cache. The renderer overlaps one read with the previous listener.
Delivery remains serial. The 16 ms period includes time already spent on
the request and delivery backpressure. Each native update still advances
at most 100 ms of log time, so slow consumers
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

## Shared transport

Each session owns one slot. Linux uses an unlinked tmpfs file (fd 3, up to
128 MiB). Windows uses a randomly named, pagefile-backed 32 MiB mapping
and a read-only Node-API reader built by Cargo as `record_slot.node`.
The high bit of the stdout length indicates a complete slot at offset zero.
Small packets under 64 KiB, packets exceeding the slot, creation failures
and unsupported platforms use the pipe. Set `LICHTBLICK_RECORD_TRANSPORT=pipe`
before launching to disable shared transport.

For eligible playback and history packets, main sends a descriptor to the
isolated preload. Preload reads once into V8-owned memory and acknowledges
the specific lease before the next write. A missing acknowledgement closes
the session after 30 seconds. A failed preload read requests a main-process
snapshot and disables direct reads for that session. Initialization and
Linux playback with an active FFmpeg decoder use the main snapshot path.

Preload transfers the ArrayBuffer to the page via a one-shot MessagePort.
Only the requesting page has the transfer secret. No native handle, path or
mapping name goes to the page. A sole large binary field uses a typed view.
Small or multiple fields are copied independently so transferring one cannot
detach sibling messages. The V8 buffer can outlive a seek or player close.
There is still one native-to-V8 copy. The renderer never wraps an external
pointer as an ArrayBuffer.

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

## Playback timing

Run `node desktop/native/smoke.cjs dist/linux-unpacked/lichtblick --pacing`
to compare a single sample, 256 overlapping copies, and a delayed bridge
(40 ms) with a slow listener (60 ms). The benchmark uses the actual Rust
process and Electron IPC. Its listener simulates a consumer, not a full
dashboard. It checks message counts, serial delivery and overlapping reads.

For a real layout set `window.lichtblickRecordTimings = []` in the renderer
DevTools console during playback. After several seconds run
`console.table(window.lichtblickRecordTimings)`. The first 300 updates are
retained. Use `delete window.lichtblickRecordTimings` to disable collection.
Only numeric data is recorded. Times are in milliseconds. Compare the
difference between successive starts with advanceMs at steady 1x speed.
Exclude seeks and pause transitions. Request includes native work and IPC.
Wait is the remaining time blocked on the previous listener. Unpack includes
metadata decoding and message assembly. Listener measures the application
callback, not GPU presentation. These durations overlap.
