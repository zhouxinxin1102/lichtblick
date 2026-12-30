## Multi-input processor acceptance with the same demo MCAP

The built-in demo registers `object-pairs` with two required inputs:
`/perception/objects` and `/prediction/objects`.
It matches objects by ID and emits a complete SceneUpdate containing purple
lines joining the perception and prediction positions. Both endpoints use
the latest available messages at the current playback time.

Open the existing demo MCAP in the Web app, add a 3D panel and set frame `map`.
Enable Geometry in both source groups, then enable
**多消息组合 / Multi-input demo → 同 ID 目标连线 / Matched object connections**.
No new MCAP generation is needed if the file already has both original topics.

Pause at the first frame: three purple lines connect A, B and C across the
two source groups. Advance through the five frames: expected pair counts
are 3, 2, 2, 0, 2, with IDs ABC, AB, BD, empty, AD.
The second frame deliberately reorders the source objects, so pairing must
follow IDs. Hide/show the combined output to check subscription backfill.
Seek between the empty frame and first frame to check stale lines clear
and valid pairs reappear. The two source Geometry layers are optional for
the processor: hiding them must leave the combined output visible.

The output Status reports missing topics or waiting inputs if either source
is unavailable. Opening a recording without one input must clear the old
connections. Same-ID pairing is example business logic, not timestamp
synchronization. Each processor output can declare its own required inputs.

## Image annotation acceptance with the same demo MCAP

Regenerate the MCAP with the existing command. It now also contains five
640×360 `foxglove.RawImage` messages on `/demo/camera/image`, with synthetic
blue objects on a dark grid. The two original object topics include pixel
bounding boxes, confidence, tracking IDs and nested attributes.

In the Web app, open the file and add an **Image** panel. Select
`/demo/camera/image` as the image topic. Under Semantic layers enable
**感知源 / perception → 图片检测 / Image detections**, corresponding to
`/perception/objects/viz/image`. Enable **Inspect objects** and click a
green box edge or its label. **Original source** should show the matching
object from `/perception/objects`, including `bbox`, `confidence`,
`trackId` and `attributes.notes`. Compare with Raw Messages and try
**Show exact full message** and **Copy source data**.

Enable the prediction annotation layer independently for orange boxes
offset ten pixels to the right. Their source must be `/prediction/objects`.
Output order is deliberately reversed; first-frame C maps to objects[2],
not objects[0]. At the next frame A changes source index. Re-select boxes
after advancing and verify IDs, source paths and timestamps.
The fourth frame is empty and should show no boxes or labels. The fifth
contains A and D. Pan/zoom the image and verify picking follows annotations.
These annotations require no camera calibration.

The same recording still supports all 3D demo checks.

## Search and highlight acceptance in the Web app

Regenerate the two-source MCAP, open it, select frame `map`, and pause at the first
message. Enable Geometry and Labels in the perception source group.
The initial geometry shows A as a sphere, B as a polyline and C as a cube.

Open **Search scene entities**. Select `target_id`, enter A, B and C on separate
lines, then click results to toggle their highlights. Results include Topic names
to distinguish Geometry, Labels and the prediction source.

Select `track_id` and enter `001`, `002`, `003` on separate lines to find the
same objects. Matching preserves leading zeros: `1` does not match `001`.
Changing the search field leaves already selected highlights active.
The current query uses one selected field at a time.

Volumes receive a golden bounding frame. Lines also turn golden.
Text also changes to black letters on an orange background so it remains
recognizable with billboard rendering. Clear highlights restores normal
line and text colors. Playback updates these styles; hidden, deleted and
reused entities must not retain old emphasis. A seek clears search highlights.

## Two original topics with the same schema

Generate `demo-objects.mcap` with the command below. It contains two original
channels, `/perception/objects` and `/prediction/objects`, both using
`demo.Objects`. The plugin declares `fromTopic` on each converter so the
same schema can use different groups depending on the exact input topic.
Omitting `fromTopic` preserves schema-wide conversion.

```sh
node packages/suite-base/src/builtinExtensions/generateDemoObjects.mjs ./demo-objects.mcap
```

Open the file in the Web app, add a 3D panel and select fixed frame `map`.
The Semantic layers tree contains 感知源 / perception and 预测源 / prediction.
Enable Geometry under each source independently. The two sets of spheres are
separated by five metres along Y. Raw Messages lists both original topics.
Each source retains its Geometry and Labels output topics.
Existing recordings must be regenerated to include the second original channel.

# Built-in extensions

Built-in extensions are TypeScript or TSX modules imported by the application and compiled by the existing Web and Desktop webpack pipelines. Add the module and one entry to the typed registry in `index.ts`; both application roots use that registry. No FOXE package or separate extension build is needed. The Hello World example registers a panel through the standard `ExtensionContext`.

The built-in loader supplies metadata and modules directly to the shared catalog. A normal catalog refresh activates each built-in module once, records its contribution points, and uses the resulting ID and panel keys for collision checks. Install, lookup, and collision checks do not call `activate()`. External FOXE loaders retain their source evaluation path.

The catalog assigns `source: "builtin"` only for the built-in loader and discards any `source` field supplied by external FOXE metadata. Built-ins cannot be installed or removed at runtime. On refresh, the catalog loads built-ins first and skips external extensions whose local ID or panel ID conflicts with a built-in. On install, conflicting external files remain stored but inactive; the result reports a conflict. There is currently no recovery UI for these retained files. The user must remove or replace the conflicting package outside this catalog flow; the catalog does not delete user files.

## Independent converter outputs

`DemoObjects.ts` is a source-tree example. When a data source exposes a topic with schema `demo.Objects`, it creates two `foxglove.SceneUpdate` topics, `<source>/viz/geometry` and `<source>/viz/labels`. For example, `/perception/objects` produces `/perception/objects/viz/geometry` and `/perception/objects/viz/labels`. The raw `/perception/objects` topic remains `demo.Objects`.

After installing the repository dependencies, generate a small public recording from the repository root and open it in the application:

```sh
node packages/suite-base/src/builtinExtensions/generateDemoObjects.mjs ./demo-objects.mcap
```

Each original channel contains five JSON messages. The perception channel is `/perception/objects`, declares the `demo.Objects` JSON schema, and moves synthetic points over five timestamps. The converter emits entities in the `map` frame. In the 3D panel choose `map` as the fixed frame, expand **Semantic layers → 感知 / Perception → 目标 / Objects** for Geometry and **调试 / Debug → 标签 / Labels** for Labels, toggle each subscription, pause, and seek. Check that the raw topic retains its input payload and each derived topic renders only its own entities. Converted events retain the exact source event in `originalMessageEvent`.

`outputTopicSuffix` is optional on `registerMessageConverter`. It is a nonempty relative path with no empty, `.` or `..` segments. The output name is the source topic followed by `/` and that suffix. Registrations declare outputs at activation time; message content cannot change their names. Duplicate suffixes for the same input schema are rejected during one extension's activation. A derived name colliding with a real topic or another derived name is omitted and logged as an error. Without this option, existing `convertTo` priority, conversion, and sampling behavior remain in place. Derived topics resolve back to their source for normal and range subscriptions. A preloaded derived branch does not include raw or sibling history unless that branch is also preloaded.

The two demo outputs both use `foxglove.SceneUpdate` but declare independent group paths.
Enable Perception alone to display spheres, Debug alone to display labels, or both
to display both. Each group switch controls only its own output.

### Semantic layers in 3D

A named converter output can declare `semanticLayer` as shown in `DemoObjects.ts`. Outputs appear in this tree when the 3D panel supports their schema, and different schemas can share a group. Supply a classification `id`, a `displayName` with required `en` and optional `zh`, and a nonempty `groupPath` of groups with the same ID and label format. IDs use ASCII letters, digits, underscores or hyphens, with optional dots between nonempty segments. Keep IDs stable when translating labels. Group identity includes the extension namespace, extension ID and ancestor IDs. If labels disagree, the first derived topic in lexical order supplies the group label. Siblings with identical labels show their derived topic names.

Group structure and names are declared by plugins through `semanticLayer.groupPath`.
Reuse a group path across outputs to combine different topics or schemas, and append
path entries to create nested groups. Each output can choose its own path.
The panel provides expand/collapse and visibility controls for these declared groups.
Previously saved custom group arrangements are ignored in favor of plugin declarations.

Open **Semantic layers** from the AppBar to see one tree for the mounted 3D and Image panels. The layout stores explicit visibility choices by extension namespace, extension ID, ordered group IDs and layer ID. Reusing that identity links outputs across topics and schemas. Give independent sources different group paths or layer IDs. Switching a layer in the sidebar or panel settings updates all panels that support it. New panels and layers that become available after calibration inherit the saved choice.

Older layouts keep their per-topic visibility until a switch is used. Conflicting values appear as a mixed switch. The first click shows the layer everywhere it is supported and saves that choice for this layout. Panel styles remain independent.

In panel settings, expand a leaf to check the source and derived names or change its color. A mixed group click shows all descendants, including filtered and collapsed leaves. Click again to hide them. **Topics** actions affect only ungrouped topics. To verify, search for Geometry, click the Objects group, clear the filter and check both leaves. Reload the layout and compare visibility and color with a second 3D panel.

### Complete SceneUpdate frames

Set `sceneUpdateMode: "snapshot"` on a named `foxglove.SceneUpdate` converter output to describe the entire current set on each successful conversion. Use stable, unique, nonblank string IDs, zero lifetime, and no explicit deletions. Return `{ entities: [], deletions: [] }` to empty just this output. Skips, errors and ticks without messages leave the previous snapshot alone. The 3D consumer checks IDs, lifetime, deletions, and the field types of normalized primitives before reconciliation. Failed validation leaves the last valid frame in place and reports a topic error. Asset loading and transform availability are handled by the renderer as usual. Keep the converter stateless. Entity timestamps and frame locking still govern transforms.

The mode travels on the message event. It requires a snapshot-aware consumer. There is no synthetic ALL deletion in the wire payload. An incremental consumer can retain omitted IDs.

For a local smoke test in Web or Desktop, open the generated MCAP, add a 3D panel, and set its fixed frame to `map`.

1. Turn on **对象 / Objects** and play from the beginning. On continuous playback, the geometry IDs are ABC, BA, BD, empty, AD. Labels retain omitted IDs because they are incremental.
2. Pause on the first frame and turn the group off. While it is off, seek to 3 seconds after the recording starts, which is the fourth message. Turn the group back on and wait for backfill. The empty snapshot must leave no stale spheres. Seek to 4 seconds after the start and verify that the spheres show A and D.
3. Toggle Labels off while Geometry stays visible. If the recording also has an unannotated scene topic, check that the group toggle leaves it alone and that **Topics → Hide all** leaves the grouped outputs alone.
4. Open a geometry object's topic settings from the selection controls. Collapse **对象 / Objects**, then change another setting. The group should stay closed until you expand it or explicitly request topic focus again.

The renderer regression uses the panel's subscription calculation and the adapter's render-state builder with paused backfill frames supplied by the test. The smoke test exercises the player and GUI around those boundaries.

## Earlier validation

Yarn 4.17.0 and project dependencies were installed through the environment proxy. Targeted catalog, contribution, details, and list unit tests passed (86 tests after the latest lifecycle coverage). `yarn run tsc --noEmit` and targeted ESLint passed. `yarn web:serve` compiled and served the page; touching `HelloWorld.tsx` triggered a successful incremental rebuild. `yarn desktop:serve` compiled successfully. The owner will perform interactive Web and Desktop acceptance locally.

## Exact source inspection (P4)

Only named snapshot `foxglove.SceneUpdate` converters can opt in by calling
`context?.addEntitySource?.(entityId, ["objects", index], optionalLabel)` synchronously.
Paths are relative to that invocation's exact `originalMessageEvent`; `[]` selects the
whole message. Multiple calls declare independent references. No serialized payload or
wire metadata is added. Invalid declarations show unavailable and warn without rejecting
otherwise valid geometry; references to unknown entity IDs warn and are omitted. Skips,
errors and rejected snapshots never publish new source state. Native, legacy and
incremental outputs retain their existing details.

The selected-object pane shows original topic, schema, receive/log time at nanosecond
precision, optional publish time, and source path. Expand the source tree, switch to the
exact full message, or copy it. Right-click a tree key to copy that subtree or a value to
copy that value. Copy uses Raw Messages' bigint/typed-array conventions (bigints become
exact decimal strings in JSON). Labels are presentation only. Schema constant labels use
Raw Messages' field associations and ambiguity marker. A plain number or an enum lacking
field-associated metadata (including some Protobuf schemas) stays raw; P4 adds no parser.

Reproduce in Web (`./ci/yarn-cloud.sh web:serve`) and Desktop
(`./ci/yarn-cloud.sh desktop:serve`, then `./ci/yarn-cloud.sh desktop:start`):

1. Generate/open the public MCAP above, choose fixed frame `map`, enable Geometry and
   select A on the first frame. Expand `attributes.notes` and `related`. They were never
   used by the converter. Compare **Show exact full message** and **Copy source data**.
2. Advance to frame 2 while A remains selected: A moves from `objects[0]` to `objects[1]`,
   geometry and nested notes update. Pause and verify the source time stays fixed.
3. Advance to frame 3 (A deleted), then frame 4 (empty). The highlight and details
   should clear while tracking reports absence.
4. Seek backward to frame 1. A should reattach. Toggle Objects off and on to confirm
   hiding cancels tracking. Select A again and reopen the same recording. The new
   source session should start without tracking. Verify Labels remains the incremental
   control and topic-settings actions still target Geometry.

The demo schema uses the existing JSON Schema parser's numeric `oneOf` constants:
`attributes.state: 2 (ACTIVE)` and `attributes.motion.state: 2 (MOVING)` must have
different labels in both subtree and full-message modes. `attributes.score` is an
ordinary number and must have no label. Frame 5 has unknown state `99`, which must stay
raw. Compare these fields with Raw Messages on `/perception/objects`. Parser-backed regression
and synthetic datatype fixtures also cover missing metadata, ambiguity, same-named
replacement definitions, repeated object reorder and precision-preserving copy.

Eligible Geometry selections are tracked across seeks within the current panel and data
source. During a seek the inspector clears its old details and waits for an accepted
snapshot. If that snapshot omits the entity, the inspector reports its absence and
restores the selection when the same ID reappears on the same derived topic. A
rejected or skipped snapshot does not confirm absence. **Stop tracking**, closing the
inspector, choosing another object, hiding the topic, or replacing its source/mapping
ends the previous tracking. Restoring a selection highlights a live primitive of the
entity, with entity-level details. Stable IDs are the converter's responsibility.

P4 commands, recorded results and unverified GUI boundaries are documented in
[P4_VALIDATION.md](P4_VALIDATION.md).

### Image annotation source details

In the Image panel, enable **Inspect objects** and select an annotation. If the
converter declares an association, **Original source** shows the associated
object from the exact input message. Otherwise the annotation's own details
are available.

Within a converter that returns `foxglove.ImageAnnotations`, declare paths
using the indices of the actual output arrays:

```ts
// The first output box was constructed from the second input object.
context?.addAnnotationSource?.(["points", 0], ["objects", 1], "Vehicle");
```

Use `circles`, `points` or `texts` as the first output path component.
Declare the association when constructing the output so filtering or
reordering detections preserves the intended source object.

## Data processor snapshots

An extension can call `registerDataProcessor` during activation. For example, a
processor can draw a reference zone even when the recording has no zone topic.

```ts
context.registerDataProcessor({
  id: "reference-zone",
  inputs: { zone: { topic: "/zone" } },
  outputs: {
    scene: {
      semanticLayer: { id: "zone", displayName: { en: "Reference zone" }, groupPath: [] },
      process: ({ inputs, currentTime }) => {
        const input = inputs.zone?.message as { width?: number } | undefined;
        const width = input?.width ?? 4;
        return {
          entities: [{
            id: "zone",
            frame_id: "map",
            timestamp: currentTime,
            cubes: [{
              pose: {
                position: { x: 0, y: 0, z: 0 },
                orientation: { x: 0, y: 0, z: 0, w: 1 },
              },
              size: { x: width, y: 2, z: 0.1 },
              color: { r: 0.2, g: 0.6, b: 1, a: 0.5 },
            }],
          }],
          deletions: [],
        };
      },
    },
  },
});
```

Open **Semantic layers** in a 3D panel and enable **Reference zone**.
Expand the layer to see its **Status**. Its switch is available before input
messages arrive and retains its saved visibility when switching recordings.
Use a frame that is meaningful for the recording, such as `map` in the example.

An empty `inputs` object creates a zero-input processor. Declare
`requiredInputs: ["left", "right"]` on an output that needs both named inputs.
The host distinguishes missing Topics from Topics waiting for messages and
only subscribes to available inputs while an output is enabled.

Handlers are synchronous, should be pure, and may run separately for each
subscribed panel. Return a complete SceneUpdate with stable entity IDs,
zero lifetime, and no explicit deletions. An empty entity list clears an
output. Named inputs use the latest received message at or before the current
playback position. Seeks and source changes clear cached inputs and use new
player backfill. This version exposes current snapshots only, without range
reads or historical output.
