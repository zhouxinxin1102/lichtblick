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
By default, the file timestamp supplies both receiveTime and publishTime. Backfill returns
the latest available message per selected topic up to and including the target.
Multi-file playback uses MultiIterableSource. An absent or broken index can
require scanning the whole file. Channels without usable descriptors are
reported and skipped. Compressed recordings and chunks above 256 MiB are
unsupported. The reader does not convert Apollo-specific messages to panel
schemas. Layouts may still require message converters.

## Playback timeline and topic stepping

For a single Record file, the playback bar displays the current time axis.
Click it to configure Recording, Measurement or Publication time. Choose
a topic in the same dialog to add previous/next message buttons to the
playback bar. Stepping pauses playback and seeks the entire player to the
closest strictly earlier/later message time on that topic. Equal times are
skipped and the boundary is a no-op.

The default recording timeline opens with metadata only; the first topic
step builds an index lazily. Alternative axes explicitly scan the recording
once and order messages using the Rust timeline index. Playback/backfill
read subscribed raw payloads directly using the indexed offsets. Changing
axis or rules reopens the existing File within the same viewer and resets
the player/cache to avoid mixing timelines. Rules are session-local.

Rules use protobuf field numbers (not field names or byte offsets), one
whitespace-separated rule per line:

```
topic /camera measured 1.2 varint ns
type example.CameraFrame published 1.3 float64 s
topic /lidar measured 1.2.1 seconds-nanos 1.2.2
```

The first column is `topic` or `type` (exact schema name). Encoding is
`varint`, `fixed32`, `fixed64`, `float32`, `float64`, or
`seconds-nanos`. Integer units are ns/us/ms/s; floats are seconds.
For seconds-nanos the last field is the protobuf path of the nanos
component. Configure both measured and published rules as appropriate.
Missing, invalid or unconfigured timestamps fall back to recording time
and are reported per topic in the player alerts. All timestamps should use
the same epoch. On alternate axes receiveTime is the selected playback time,
and publishTime is the actual extracted publication time if available.

This initial integration is single-file only. Native JPEG virtual topics
are intentionally available only on recording time: sorting encoded video
by another timestamp is not guaranteed to preserve decode order. Raw topics
remain usable on every axis. Multi-file playback remains unchanged.

## Rebuild and test

The checked-in reader.wasm is the runtime asset. From this directory, run
`rustup target add wasm32-unknown-unknown` then `./build.sh` with Rust 1.89,
Git and GNU sed. The script fetches the pinned Apache-2.0 parser, exposes
its borrowed message visitor, and uses its metadata and timeline APIs. LICENSE and NOTICE accompany the fixture and are embedded as custom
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

## File format detection

Local picker and drag/drop recognize Cyber Record by its actual section layout
and Protobuf Header, even if the filename has no extension or uses .bin, .dat,
or a different suffix. The probe reads at most 2080 bytes, checks the header
version and the next section's bounds, and does not initialize the WASM reader.
It is a format check, not a full integrity check. Initialization continues to
validate schema and chunks. Multi-file selection requires a common data source.
The desktop folder browser also probes files with unfamiliar suffixes.

Lichtblick's extension SDK supports an optional `probeFile(reader)` on a file
Data Loader. Older suffix-only registrations still work. A positive content
probe takes precedence over suffix-only matching. For a suffix-independent
loader, register a stable `id` instead of `supportedFileType`:

```ts
ctx.registerDataLoader({
  type: "file",
  id: "custom-format",
  wasmUrl,
  supportsMultiFile: true,
  async probeFile(reader) {
    if (reader.size < 4) {
      return false;
    }
    const header = await reader.read(0, 4);
    return header[0] === 0x43 && header[1] === 0x55 &&
      header[2] === 0x53 && header[3] === 0x54; // example signature
  },
});
```

The reader exposes only the selected file's name, size, and bounded byte reads
(64 KiB, 16 reads, two-second asynchronous deadline per probe). Do not build an
index in this callback. This is a Lichtblick SDK addition, not a change to the
existing Foxglove WASM Data Loader ABI. If several loaders recognize the files,
the user can explicitly choose one; if no loader recognizes a single file, the
user can manually try an installed content-aware loader.
