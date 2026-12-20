# Built-in extensions

Built-in extensions are TypeScript or TSX modules imported by the application and compiled by the existing Web and Desktop webpack pipelines. Add the module and one entry to the typed registry in `index.ts`; both application roots use that registry. No FOXE package or separate extension build is needed. The Hello World example registers a panel through the standard `ExtensionContext`.

The built-in loader supplies metadata and modules directly to the shared catalog. A normal catalog refresh activates each built-in module once, records its contribution points, and uses the resulting ID and panel keys for collision checks. Install, lookup, and collision checks do not call `activate()`. External FOXE loaders retain their source evaluation path.

The catalog assigns `source: "builtin"` only for the built-in loader and discards any `source` field supplied by external FOXE metadata. Built-ins cannot be installed or removed at runtime. On refresh, the catalog loads built-ins first and skips external extensions whose local ID or panel ID conflicts with a built-in. On install, conflicting external files remain stored but inactive; the result reports a conflict. There is currently no recovery UI for these retained files. The user must remove or replace the conflicting package outside this catalog flow; the catalog does not delete user files.

## Independent converter outputs

`DemoObjects.ts` is a source-tree example. When a data source exposes a topic with schema `demo.Objects`, it creates two `foxglove.SceneUpdate` topics, `<source>/viz/geometry` and `<source>/viz/labels`. For example, `/demo/objects` produces `/demo/objects/viz/geometry` and `/demo/objects/viz/labels`. The raw `/demo/objects` topic remains `demo.Objects`.

The synthetic input payload is `{ "objects": [{ "id": "one", "x": 1, "y": 2, "z": 0, "label": "One" }] }`. Publish it on a `demo.Objects` topic with a `map` frame, or create a short recording with that topic and schema, then open it in the application. In the 3D panel select the geometry and labels topics separately, toggle each subscription, pause and seek. Check that the raw topic retains its input payload, each derived topic renders only its own entities, and each converted event points to the exact source event through `originalMessageEvent`. The 3D panel requires the usual `map` frame or a matching fixed frame.

`outputTopicSuffix` is optional on `registerMessageConverter`. It is a nonempty relative path with no empty, `.` or `..` segments. The output name is the source topic followed by `/` and that suffix. Registrations declare outputs at activation time; message content cannot change their names. Duplicate suffixes for the same input schema are rejected during one extension's activation. A derived name colliding with a real topic or another derived name is omitted and logged as an error. Without this option, existing `convertTo` priority, conversion, and sampling behavior remain in place. Derived topics resolve back to their source for normal and range subscriptions; `preload: true` includes only the selected derived branches in `allFrames`.

## Validation

Yarn 4.17.0 and project dependencies were installed through the environment proxy. Targeted catalog, contribution, details, and list unit tests passed (86 tests after the latest lifecycle coverage). `yarn run tsc --noEmit` and targeted ESLint passed. `yarn web:serve` compiled and served the page; touching `HelloWorld.tsx` triggered a successful incremental rebuild. `yarn desktop:serve` compiled successfully. The owner will perform interactive Web and Desktop acceptance locally.
