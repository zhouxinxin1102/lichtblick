// SPDX-License-Identifier: MPL-2.0
// Run from the repository root after building the host player.
const assert = require("node:assert/strict");
const path = require("node:path");
require("ts-node").register({
  transpileOnly: true,
  compilerOptions: { rootDir: ".", module: "commonjs" },
});
const {
  NativeRecordProcess,
} = require("../../packages/suite-desktop/src/main/NativeRecordProcess");
const binary = path.join(
  __dirname,
  "dist",
  process.platform + "-" + process.arch,
  process.platform === "win32" ? "lichtblick-record.exe" : "lichtblick-record",
);
const sample = "packages/suite-base/src/players/IterablePlayer/Record/demo.record";

async function run(mode) {
  process.env.LICHTBLICK_RECORD_TRANSPORT = mode;
  // Overlapping files force both transport paths without a large checked-in fixture.
  const session = new NativeRecordProcess(binary, Array(64).fill(sample));
  const read = (command) => session.request(JSON.stringify(command));
  const meta = (packet) => JSON.parse(packet.subarray(4, 4 + packet.readUInt32LE()).toString());
  try {
    const { start, end } = meta(await session.request());
    const range = { op: "range", topics: ["/demo/point"], start, end };
    const raw = await read({ ...range, format: "protobuf" });
    assert.ok(raw.length >= 65536);
    const copy = Buffer.from(raw);
    const token = session.retain(raw);
    assert.ok(token);
    const startOfData = 4 + raw.readUInt32LE();
    assert.deepEqual(
      session.resolve(token, startOfData, 10),
      raw.subarray(startOfData, startOfData + 10),
    );
    assert.equal(session.resolve(token, 0, 10), undefined);
    assert.equal(session.resolve(token, startOfData, raw.length), undefined);
    const [decoded, invalid, seek] = await Promise.all([
      read(range),
      read({ op: "range" }),
      read({ seek: start, topics: range.topics }),
    ]);
    assert.equal(meta(decoded).messages.length, 64 * 15);
    assert.match(meta(invalid).error, /end required/);
    assert.equal(meta(seek).messages[0].message.label, "point-0");
    assert.deepEqual(raw, copy);
    session.retain(seek);
    assert.equal(session.resolve(token, startOfData, 10), undefined);
    assert.equal(meta(raw).messages.length, 64 * 15);
    if (mode === "pipe") {
      assert.equal(session.getSharedBytes(), 0);
    } else if (["linux", "win32"].includes(process.platform)) {
      assert.equal(session.getSharedBytes(), raw.length + decoded.length);
      let lease;
      const direct = await session.request(JSON.stringify(range), (_, size, key) => {
        lease = { size, key };
      });
      assert.equal(direct.length, 0);
      assert.equal(lease.size, decoded.length);
      const queued = read({ ...range, format: "protobuf" });
      await assert.rejects(session.release("stale", "read"), /Expired/);
      const recovered = await session.release(lease.key, "fallback");
      assert.deepEqual(recovered, decoded);
      assert.deepEqual(await queued, raw);
      await assert.rejects(session.release(lease.key, "read"), /Expired/);
      const inline = await session.request(JSON.stringify(range), () => {
        assert.fail("Direct reads must stay disabled after a failed mapping");
      });
      assert.deepEqual(inline, decoded);
    }
    return { raw, decoded };
  } finally {
    session.close();
  }
}
async function testVideo() {
  const { execFileSync } = require("node:child_process");
  const { HevcDecoder } = require("../../packages/suite-desktop/src/main/hevcDecoder");
  const {
    rememberRecordBytes,
    decodeRecordVideo,
  } = require("../../packages/suite-base/src/desktopMedia");
  const frame = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=s=320x240",
    "-frames:v",
    "1",
    "-c:v",
    "libx265",
    "-preset",
    "ultrafast",
    "-x265-params",
    "bframes=0:pools=none:frame-threads=1:log-level=error",
    "-f",
    "hevc",
    "pipe:1",
  ]);
  const session = new NativeRecordProcess(binary, [sample]);
  const decoder = new HevcDecoder(
    path.resolve("desktop/hevc/dist/linux-" + process.arch + "/decoder"),
  );
  try {
    await session.request();
    const packet = Buffer.concat([Buffer.alloc(4), frame]);
    const token = session.retain(packet);
    assert.ok(token);
    const data = Uint8Array.from(frame);
    rememberRecordBytes(data, { session: "test", token, offset: 4, length: data.length });
    let misses = 0;
    const bridge = {
      decodeRecord: async (_, ref) => {
        const bytes = session.resolve(ref.token, ref.offset, ref.length);
        return bytes && decoder.decode(bytes);
      },
      decode: async (_, bytes) => {
        misses++;
        return decoder.decode(bytes);
      },
    };
    const first = await decodeRecordVideo(bridge, "video", data);
    assert.equal(first.width, 320);
    assert.equal(misses, 0);
    session.retain(Buffer.alloc(4));
    const second = await decodeRecordVideo(bridge, "video", data);
    assert.equal(misses, 1);
    assert.deepEqual(first.pixels, second.pixels);
    console.log("HEVC snapshot and evicted fallback match");
  } finally {
    session.close();
    decoder.close();
  }
}

(async () => {
  if (process.argv.includes("--hevc")) {
    await testVideo();
  }
  const baseline = await run("pipe");
  const shared = await run("shm");
  assert.deepEqual(shared, baseline);
  console.log(
    "Overlapping records, slot reuse, history recovery and pipe parity passed",
    shared.raw.length,
    shared.decoded.length,
  );
})();
