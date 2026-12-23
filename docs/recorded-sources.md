# Recorded source extensions (API v1)

A trusted extension can connect to a finite remote recording. It supplies a
JavaScript bundle for a host-created Web Worker. The existing IterablePlayer
handles subscriptions, caching, seek, playback and deserialization. The
extension owns the backend protocol. Live-only streams are outside v1.
For Foxglove WASM file plugins see [Data Loaders](data-loaders.md).

## Try the HTTP example

From a repository checkout with dependencies installed, run

```sh
node examples/recorded-source/build.cjs
node examples/recorded-source/server.cjs
```

Install the generated `recorded-http.foxe` by dropping it into the app.
Choose **Open a new connection → Recorded HTTP demo**. Enter
`http://127.0.0.1:8791` for Endpoint and `demo` for Recording ID.
Subscribe to /left or /right in Raw Messages. Plot /right.value. The service
returns ten samples per topic, one per second. At 5 seconds expect 5 and 105.
Seek backward, change topics while paused and resume playback. Stop the
fixture with Ctrl+C. It serves only synthetic data on loopback with open
CORS. Use a permitted origin and HTTPS where required.

## Package an extension

The public types are in `@lichtblick/suite` from this checkout. Bundle the
worker separately as a self-contained CommonJS module with named export
`createSource`. The synchronous factory receives a plain object of declared
field values. Perform asynchronous setup in initialize. For TypeScript, use
type-only imports and bundle all runtime dependencies, for example

```sh
./ci/yarn-cloud.sh esbuild worker.ts --bundle --platform=browser --format=cjs --outfile=worker.cjs
```

[build.cjs](../examples/recorded-source/build.cjs) reads the worker text at
build time and embeds it as a JSON string literal in dist/extension.js.
Include package.json and dist/extension.js at the root of the ZIP with a
.foxe suffix. No main-thread closure, filesystem path, runtime require or
worker RPC code is needed. A built-in activation can register the same text.

```ts
import type { ExtensionContext } from "@lichtblick/suite";

export function activate(ctx: ExtensionContext) {
  ctx.registerRecordedSource({
    apiVersion: 1,
    id: "history",
    displayName: "History",
    description: "Open a recording",
    fields: [
      { id: "endpoint", label: "Endpoint" },
      { id: "token", label: "Access token", secret: true },
    ],
    workerSource: bundledWorkerText,
  });
}
```

IDs start with an ASCII letter and may also contain digits, periods, hyphens
and underscores. Field IDs must be unique. Unsupported versions or duplicate
source IDs invalidate recorded registrations for that activation. The host
scopes source IDs by namespace and extension ID. Built-in IDs and aliases
win collisions. Ambiguous registrations are omitted. Replacement, catalog
reload with new registrations and removal close affected sessions. Reconnect
to use the new version.

## Worker contract

See [worker.cjs](../examples/recorded-source/worker.cjs) and the public
RecordedSource, RecordedSourceFactory and RecordedSourceQuery types.

- initialize(signal) returns finite start and end times, unique topics with
  schemaName, messageEncoding and optional schemaEncoding/schemaData,
  optional per-topic numMessages and optional alerts. Use a supported host
  decoder. The sample uses JSON and JSON Schema.
- messageIterator receives topic names, optional inclusive start/end and an
  AbortSignal. Yield MessageEvent<Uint8Array> in nondecreasing receiveTime
  order. Times are integer seconds and nanoseconds in [0, 1000000000).
  Use independent cursors and return normally at EOF. Empty selections yield
  no events. Use finally to release per-iterator resources.
- getBackfillMessages receives topics, time and a signal. Return at most one
  latest event per requested topic at or before time. Omit missing topics.
- The adapter copies message bytes before transfer, so a plugin may reuse
  backing storage after yield. Keep all other metadata cloneable. Return
  serialized messages only. The sample buffers a small query result.
  Production sources should page or stream large ranges.
- Pass each signal into fetch or cancel the corresponding backend operation.
  Ending a cursor cancels that cursor only. Session shutdown aborts all
  requests and calls terminate to release shared connections. The host
  allows one second for graceful plugin shutdown before disposing the worker.
  A worker failure rejects pending operations. Reopening starts a new session.
- The host skips recents for the whole connection and supplies no parameters
  to player URL state. Secret fields are masked. Never put secrets into
  labels, alerts, diagnostic text, recording metadata, URLs or logs. Trusted
  plugin code can access the entered values. Browser CORS, CSP, mixed content
  and network permissions apply. Use browser-supported transports.

## Test

```sh
./ci/yarn-cloud.sh test --config packages/suite-base/jest.config.json --runInBand RecordedSourceFactory.test
```

The test builds and installs the FOXE with fake IndexedDB, starts a loopback
HTTP server on an ephemeral port and uses Comlink over MessageChannel with
the real player. It requires permission to bind a local port.

## Remote MCAP shards

See the [Range MCAP example](../examples/range-mcap/README.md) for a packaged
external extension, indexed MCAP fixtures and a loopback Range service.

A field with `multiline: true` still receives a string, including line breaks.
Secret fields are always single-line.

The host normally replaces thrown errors with a generic message, since errors
from libraries or network calls can contain credentials. To report an actionable
failure, a trusted extension can explicitly set the name of an Error to
`RecordedSourceError`. The host displays up to 512 characters of its message.
Use only fixed wording and safe diagnostic values such as HTTP status codes or
object positions. Keep the original error in the cause if needed. Do not copy
credentials, URL parameters, response bodies, or backend error text into the
displayed message.
