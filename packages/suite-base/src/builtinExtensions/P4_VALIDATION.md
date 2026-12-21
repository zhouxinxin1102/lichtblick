# P4 validation

Base: `develop` at `92ab84ed5e79e3d45d19e0bfb69ff50654c0161d`.

## Commands

Dependency setup used `./ci/yarn-cloud.sh install --immutable --mode=skip-build`.
All Yarn commands below use the repository's Cloud wrapper.

Regression command (paths are relative to the repository root):

```sh
./ci/yarn-cloud.sh test --runInBand --watch=false \
  packages/suite-base/src/components/PanelExtensionAdapter/messageProcessing.test.ts \
  packages/suite-base/src/components/PanelExtensionAdapter/renderState.test.ts \
  packages/suite-base/src/providers/helpers/buildContributionPoints.test.ts \
  packages/suite-base/src/panels/ThreeDeeRender/Renderer.test.ts \
  packages/suite-base/src/panels/ThreeDeeRender/RendererOverlay.test.tsx \
  packages/suite-base/src/panels/ThreeDeeRender/semanticLayers.test.ts \
  packages/suite-base/src/panels/ThreeDeeRender/ThreeDeeRender.test.tsx \
  packages/suite-base/src/panels/ThreeDeeRender/Interactions/SourceDetails.test.tsx \
  packages/suite-base/src/builtinExtensions/DemoObjects.test.ts \
  packages/suite-base/src/util/entitySources.test.ts \
  packages/suite-base/src/util/enums.test.ts \
  packages/suite-base/src/panels/RawMessagesCommon
```

Type and build commands:

```sh
./ci/yarn-cloud.sh tsc --noEmit
./ci/yarn-cloud.sh tsc --noEmit -p packages/suite-base/tsconfig.json
./ci/yarn-cloud.sh web:build:dev
```

Targeted ESLint covers every changed TS/TSX/MJS file, including the new files;
Biome formatting and `git diff --check` cover the patch. The generated MCAP is
written outside the repository and is not committed.

## Recorded results

- Regression command: **24 suites, 442 tests passed**, no snapshot tests.
- Root `tsc --noEmit`: passed. This checks root tooling, not suite-base source.
- `tsc --noEmit -p packages/suite-base/tsconfig.json`: passed, including source and tests.
- `web:build:dev`: webpack compiled successfully.
- Desktop: all five original `desktop/webpack.config.ts` configurations compiled
  successfully when selected and run one at a time; the final renderer change
  was rebuilt separately as well.
- Targeted ESLint, Biome formatting and patch whitespace checks: passed.
- Public MCAP generation and stream-reader read-back: passed; five frames, reordered
  indices, an empty frame, both nested enum definitions and raw unknown value `99`.

Checks were serialized after parallel heavy checks exceeded the 8 GiB environment's
memory limit (OOM records observed; a full type-check exited 137 and the first Desktop
build exited 129 without a compilation conclusion). A concurrent regression attempt
had one existing 5-second `ThreeDeeRender` timeout; the full serial rerun passed with
the original timeout unchanged. Initial Web type errors in the new sidecar's readonly
compatibility and target-library API usage were corrected before the successful build.

Desktop serialization used a temporary, uncommitted selector file:

```ts
import configurations from "./desktop/webpack.config";
export default configurations[Number(process.env.P4_CONFIG_INDEX)];
```

```sh
for p4_config_index in 0 1 2 3 4; do
  P4_CONFIG_INDEX="$p4_config_index" ./ci/yarn-cloud.sh webpack \
    --mode development --config .p4-desktop.config.ts || exit
done
# Repeat index 3 after the final RendererOverlay cleanup, then remove the selector.
```

## Coverage and limits

- Real built-in registration → render-state adapter → renderer tests retain the
  exact original event, including duplicate timestamps and reordered indices.
- Accepted-frame tests cover retained primitives, multiple primitive types sharing
  one frame, identical IDs on independent topics, rejected snapshots, empty frames,
  hide/seek/source invalidation and pool reference release. Existing native and
  incremental renderer controls remain in the regression suites.
- Converter tests cover multiple references/outputs, same-input re-conversion,
  closed collectors, skipped/failed conversion and invalid/unknown declarations.
- Real react-json-tree UI tests cover source/full-message modes, nested labels,
  copied raw numeric/bigint values, same-named replacement schema definitions,
  missing metadata, changed frame/index and partial unavailable references.
  RendererOverlay tests check endFrame refresh and unchanged-frame stability.
- The public demo schema is parsed through the existing JSON Schema parser in
  regression tests. ROS constant blocks, both enum annotations and ambiguity
  retain Raw Messages' interpretation. No new schema parser is introduced.

Interactive Web/Desktop playback, physical picking, real OS clipboard, and an
end-to-end player/GUI seek/source-switch session have not been performed. The
adapter/renderer and jsdom tests exercise those boundaries separately. Follow the
[README smoke steps](README.md#exact-source-inspection-p4) on Web and Desktop.
Protobuf labels depend on existing field associations; metadata without an
unambiguous association is not a promise of enum support. Historical source
retrieval and incremental provenance remain outside P4.
