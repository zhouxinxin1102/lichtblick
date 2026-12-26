# Remote MCAP shards

From the repository root with dependencies installed and Node.js 24:

```sh
node examples/range-mcap/build.cjs
node examples/range-mcap/server.cjs
```

Install `range-mcap.foxe` by dropping it into a Lichtblick build with the
recorded-source API. Open **Open a new connection → Remote MCAP shards**.
Enter `http://127.0.0.1:8792` and paste these object references:

```text
cos://demo/left
cos://demo/right
```

Lichtblick saves the HTTP(S) service origin and the ordered object list in the
page URL. Refresh or open the link in another tab to reopen the same files.
The extension must be installed and the service must be reachable in the new
tab. An endpoint with a query string, credentials, or a non-root path can be
entered manually where supported, but its connection parameters are excluded
from the saved link.

The service generates public synthetic MCAP bytes in memory. It prints each
requested offset and length. Subscribe to `/left` and `/right` in Raw Messages
or Plot their `.value` fields. Playback visits values **10, 20, 30, 31, 32, 50,
70, 80**. Both topics have a message at second 3, and value 32 arrives one
nanosecond later. Seek forward and back and change subscriptions while paused.
At second 6 the latest values are 50 on `/left` and 32 on `/right`.

```sh
node --test examples/range-mcap/worker.test.cjs
./ci/yarn-cloud.sh tsc -p examples/range-mcap
```

## Service integration

The shipped package speaks the development protocol in [objectReader.ts](objectReader.ts).
Production authentication and other service-specific requirements are pending. Replace `mockObjectOpener` in the
worker's factory with an `OpenObject` implementation when the service contract
is available. The opener resolves a logical reference to an immutable object
snapshot and returns the object size from service metadata. Its reader accepts
a zero-based byte offset, length and abort signal and returns exactly that
range. The opener and every read must honor cancellation. The mock adapter
uses stateless requests and holds no connection handle. Ensure production
requests address the same object version throughout the session.

The default adapter maps `cos://bucket/path/to/file.mcap` to
`/api/oss/bucket/path/to/file.mcap` on the endpoint origin. Each path segment
is URL-encoded separately; dot segments are rejected. The endpoint path is
replaced, and any endpoint query parameters are preserved. `HEAD` reports `Content-Length`. `GET` accepts a single HTTP
`Range` and returns status 206, exact `Content-Range` and raw identity bytes.
The mock is unauthenticated and binds to loopback. A browser service must
permit the app origin and expose headers used by its adapter.

Once the production service specifies authentication, declare any required
credential fields with `secret: true` and pass their values directly to the
replacement adapter. The host excludes secret fields from URL persistence.
Only opt public fields into `urlPersistence`, and keep secrets out of errors,
alerts and logs.

## Indexed playback and limits

- Each object must be a nonempty chunked MCAP with a summary, chunk and message
  indexes, channels and any referenced schemas. Every message must be in an
  indexed chunk. Unindexed and empty MCAPs are rejected. There is no full-file
  fallback. Uncompressed, Zstandard, LZ4 and bzip2 chunks use the existing
  MCAP library and bundled decompression handlers.
- Opening reads only the header, footer and summary. Time- and topic-filtered
  queries read relevant message indexes and chunks. Backfill reads backward
  per topic and stops at its latest message. The host manages playback caching.
- Up to 32 shards open one at a time. Up to four playback, preload or backfill
  queries can run concurrently, each with at most one network request in
  flight. Header and summary reads are limited to 4 MiB each. Other range
  reads and decompressed chunks are limited to 16 MiB each. The sum of the
  shard peaks for overlapping chunks and decoded message indexes is limited
  to an estimated 128 MiB per query. This estimate covers indexed chunk data
  and message offsets, with separate bounds for summaries, responses and
  concurrent queries. A single backfill returns at most 64 MiB of message bytes.
  The worker does not maintain a second playback cache.
- Shard clocks and topic ownership must be aligned by preprocessing. Equal
  log times across shards are ordered by input position. The original log and
  publish times, message bytes and schemas are preserved.
