# Local Data Loader compatibility

| Layer | v0.1.0 Apollo target |
|---|---|
| FOXE | CommonJS activate, embedded data URL. @foxglove/extension is type-only and bundled away. |
| Registration | File suffix and multi-file flag, scoped to extension catalog |
| WASM | Core wasm32 wit-bindgen 0.49, foxglove:loader@0.1.0, cabi_realloc and post-return |
| Imports | Synchronous scoped readers, resource tables, optional console |
| Decoding | Serialized IterablePlayer source and existing Protobuf FileDescriptorSet decoder |
| Lifecycle | One worker per open source, independent iterator resources |
| Web / Desktop | Shared worker code, GUI checks pending |

## Reproduce

Use the [original Apollo Cyber Record v0.1.0 release](https://github.com/XiaoJiaoYaZi/foxglove-cyber_record-extension/releases/tag/v0.1.0).
Its [source](https://github.com/XiaoJiaoYaZi/foxglove-cyber_record-extension/tree/48c1e87e1aa66c58c04181900b0153da20a3147d)
locks foxglove_data_loader 0.2.1. The WIT package version is independent.

```sh
export APOLLO_FIXTURE="$(mktemp -d)"
repo=https://github.com/XiaoJiaoYaZi/foxglove-cyber_record-extension
curl -fL "$repo/releases/download/v0.1.0/xiaojiaoyazi.foxglove-cyberrecord-0.1.0.foxe" -o "$APOLLO_FIXTURE/apollo.foxe"
curl -fL https://raw.githubusercontent.com/XiaoJiaoYaZi/foxglove-cyber_record-extension/48c1e87e1aa66c58c04181900b0153da20a3147d/test-data/demo.record -o "$APOLLO_FIXTURE/demo.record"
echo "905c8ba831d1b6c8e5e25ce0d1a481e8cf6c1bf44a8f78a996e56e8417751697  $APOLLO_FIXTURE/apollo.foxe" | sha256sum -c -
echo "edddc581b8de5172994c3e074d00336cb4edf3fb0c5b46291bbcf29e7817994e  $APOLLO_FIXTURE/demo.record" | sha256sum -c -
./ci/yarn-cloud.sh test --runInBand DataLoaderSource.test
```

The optional integration test runs only when APOLLO_FIXTURE is set. It uses
the browser extension installer with fake IndexedDB and in-memory file slices.
For a manual check, drop the FOXE into the workspace, finish installation,
then open demo.record separately. Select /demo/point in Raw Messages and
plot /demo/point.x. Expect 15 points labeled point-0 through point-14
and 15 /demo/status messages. Seek to 1.2 s, 0.3 s and 1.2 s while paused,
then change subscriptions and resume playback.

## Boundaries

* Exact, case-sensitive suffixes. Rename split segments such as
  drive.record.00000 to drive-00000.record. Select distinct basenames.
  The plugin merges topics. Overlap can duplicate or reorder messages.
  Use non-overlapping segments with consistent schemas. A two-copy test
  checks both readers and counts only.
* Built-in suffixes and .json/.foxe take precedence. Duplicate registrations
  in one activation invalidate its loaders. Ambiguous extensions fail on open.
  Uninstall and replacement affect future opens. Existing playback keeps its
  isolated instance until the source closes. No file paths outside the
  selection are resolved. Install only trusted extensions, since activation
  runs JavaScript and synchronous WASM calls cannot be interrupted mid-call.
* No external module resolution for Foxglove runtime packages, remote loaders,
  WASI or arbitrary component binaries. The pinned bundle has no runtime
  import of @foxglove/extension. The worker uses FileReaderSync and the
  browser WebAssembly API. It copies guest-owned buffers before post-return.
  The host keeps no message cache outside the existing player.
* Apollo is Apache-2.0. The public foxglove_data_loader crate including
  loader.wit is MIT. The host implements its core ABI directly in TypeScript
  under MPL-2.0. No new runtime dependency or redistributed guest binary.
  For new releases inspect WebAssembly.Module.imports and exports, compare
  the pinned WIT and canonical layouts, then repeat artifact and GUI tests
  before extending compatibility. Matching export names alone cannot prove
  layout compatibility.

## Verification on develop 1d6de63fe

* With APOLLO_FIXTURE set, `./ci/yarn-cloud.sh test --runInBand --config packages/suite-base/jest.config.json --silent DataLoaderSource.test WorkerSerializedIterableSource.test WorkerSerializedIterableSourceWorker.test buildContributionPoints.test ExtensionCatalogProvider.test useOpenFile.test IterablePlayer.test.ts` passed 132 tests in 7 suites.
* `./ci/yarn-cloud.sh run tsc --noEmit`, `./ci/yarn-cloud.sh tsc --noEmit -p packages/suite-base` and targeted ESLint on all changed TS/TSX files exited 0.
* A separate headless Chromium smoke test bundled DataLoader.worker.ts with esbuild, activated the released extension.js, passed a real File through Comlink and read 30 messages plus both backfill topics. This did not exercise the application UI.
* Web and Electron GUI installation, Raw Messages, Plot, real segmented recordings and corruption during iteration remain unverified. Keep issue 17 open for those checks.
