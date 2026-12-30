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
