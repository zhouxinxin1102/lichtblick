# Built-in Apollo Cyber Record player

Open an uncompressed Apollo Cyber RT 1.x recording from the file picker, drag
files onto the workspace, or double-click a file in the desktop folder browser.
For numbered segments such as drive.record.00000 and drive.record.00001,
drop them together if the picker hides numeric extensions. Each selected file
is read directly. No conversion, extension, Apollo installation or server is
required. The built-in factory takes precedence over extension data loaders
registered for the same suffix.

The worker compiles the bundled Rust WebAssembly reader once per selection.
The reader imports synchronous file slices from the worker and converts
ProtoDesc to FileDescriptorSet, including dependencies. Existing Protobuf
deserializers produce the same message objects used by the rest of the player.
The file timestamp supplies both receiveTime and publishTime. Backfill returns
the latest available message per selected topic up to and including the target.
Multi-file playback uses MultiIterableSource. An absent or broken index can
require scanning the whole file. Channels without usable descriptors are
reported and skipped. Compressed recordings and chunks above 256 MiB are
unsupported. The reader does not convert Apollo-specific messages to panel
schemas. Layouts may still require message converters.

## Rebuild and test

The checked-in reader.wasm is the runtime asset. From this directory, run
`rustup target add wasm32-unknown-unknown` then `./build.sh` with Rust 1.89,
Git and GNU sed. The script fetches the pinned Apache-2.0 parser, exposes
its borrowed message visitor, and fixes the section offset on the recovery
path. LICENSE and NOTICE accompany the fixture and are embedded as custom
sections in the module. From the repository root run
`./ci/yarn-cloud.sh jest --runInBand RecordSource.test.ts`.

The upstream demo.record contains 15 point and 15 status messages in three
chunks. It exercises reflection, timestamp filtering, backfill, and index
recovery without generated Apollo message classes.

## Desktop JPEG decoding (Issue #81)

The Desktop app uses the FFmpeg and FFprobe executables included in its pinned
native package. No environment variable or system FFmpeg installation is
required. Web retains the existing WebCodecs behavior.

When opening a Cyber Record, supported compressed camera channels gain a
virtual `<original-topic>/jpeg` topic with the standard
`foxglove.CompressedImage` schema. Select it in the Image or 3D panel.
The original topics are preserved; subscribing only to them does not trigger
native decoding. The virtual images preserve the original message times,
camera frame ID and image timestamp. No data is written to the recording.

This path supports Foxglove CompressedVideo and Apollo CompressedImage carrying
H.264/H.265 access units, one per message, in decode order, with in-band
configuration at closed IDRs. It does not support arbitrary private schemas,
open-GOP/CRA seeks, or H.264 AVCC. A GOP is decoded using isolated CPU processes
and JPEG frames are mapped to their original access units via packet offsets,
including reordered B frames. An ambiguous, corrupt or oversized GOP yields no
derived JPEG rather than a stale image. The raw topic remains available.
Requests are bounded to 256 packets, 32 MiB input, 48 MiB output and
4096 × 2304 maximum pixels; the per-source cache is limited to 64 MiB.
Each subprocess has a 60-second timeout. Seeking can require decoding the
entire GOP, so latency is expected. This is not a GPU acceleration path.

Real synthetic bitstream tests (including B frames, seeks and cancellation):
`LICHTBLICK_TEST_FFMPEG_DIR=/usr/bin ./ci/yarn-cloud.sh test --runInBand IterableJpegDecoder.test.ts`.
The test requires FFmpeg with libx264 and libx265 encoders to generate the
fixtures. To exercise the packaged decoder, also set
`LICHTBLICK_TEST_JPEG_DECODER_DIR` to the prepared `desktop/jpeg/dist/<target>`
directory. The packaged decoder does not require these encoders.

### Persistent decoder service (Issue #84)

When a `vdecoder` executable (built by
[videoDecoder](https://github.com/zhouxinxin1102/videoDecoder), `decoder/`) sits in
the same directory as the FFmpeg tools, Desktop uses
`PersistentJpegDecoder` instead of spawning `ffprobe`/`ffmpeg` per GOP. A single
long-lived process hosts one libavcodec context per request, with a bounded
queue (backpressure), in-process cancellation and no Base64/JSON transport. The
contract is unchanged: results are indexed by input packet and any missing,
damaged or ambiguous frame rejects the whole request. Without `vdecoder` the CLI
decoder above is used. Supported platforms for the service: Windows and Linux.

Tests: `LICHTBLICK_TEST_VDECODER_DIR=<dir containing vdecoder> ./ci/yarn-cloud.sh test PersistentJpegDecoder.test.ts`
(needs `ffmpeg`/`ffprobe` with libx264/libx265 on `PATH`; skipped when unset).
Known limit: libavcodec's HEVC decoder conceals some truncated slices without reporting an error.
