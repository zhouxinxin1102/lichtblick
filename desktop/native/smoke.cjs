// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-License-Identifier: MPL-2.0
const esbuild = require("esbuild");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { _electron } = require("playwright");

async function smoke() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-record-"));
  const compiled = await esbuild.build({
    stdin: {
      contents:
        'export {NativePlayer} from "./NativePlayer"; export {receiveRecord} from "./recordTransfer";',
      resolveDir: path.resolve("packages/suite-base/src/players"),
    },
    alias: { "@lichtblick/suite-base": path.resolve("packages/suite-base/src") },
    bundle: true,
    loader: { ".wasm": "dataurl" },
    format: "iife",
    write: false,
    globalName: "TestPlayer",
    external: ["path", "fs"],
    define: {
      global: "globalThis",
      __filename: '"NativePlayer.ts"',
      "process.env.NODE_ENV": '"production"',
    },
  });
  const app = await _electron.launch({
    executablePath: path.resolve(process.argv[2]),
    args: [
      ...(process.argv[3] ? [process.argv[3]] : []),
      "--no-sandbox",
      "--disable-gpu",
      "--user-data-dir=" + dir,
    ],
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => window.desktopMedia?.startRecord != null);
    await page.evaluate(() => {
      const input = document.createElement("input");
      input.type = "file";
      input.id = "test-native";
      document.body.appendChild(input);
    });
    await page
      .locator("#test-native")
      .setInputFiles("packages/suite-base/src/players/IterablePlayer/Record/demo.record");
    await page.evaluate(compiled.outputFiles[0].text + "\nwindow.TestPlayer=TestPlayer;void 0;");
    if (process.argv.includes("--pacing")) {
      await require("./pacing.cjs")(page);
      return;
    }
    if (
      ["linux", "win32"].includes(process.platform) &&
      process.env.LICHTBLICK_RECORD_TRANSPORT !== "pipe"
    ) {
      const transfer = await page.evaluate(async () => {
        const bridge = window.desktopMedia;
        const id = "shared-batch";
        const file = document.querySelector("#test-native").files[0];
        try {
          await bridge.startRecord(id, Array(64).fill(file));
          const request = async (format) => {
            const command = JSON.stringify({
              op: "range",
              topics: ["/demo/point"],
              format,
              end: "1700000002000000000",
            });
            return (
              await window.TestPlayer.receiveRecord(async (channel, secret) => {
                const packet = await bridge.requestRecord(id, command, channel, secret);
                if (packet.byteLength !== 0) {
                  throw new Error("Expected a transferred Record batch");
                }
                return { packet };
              })
            ).packet;
          };
          const [raw, decoded] = await Promise.all([request("protobuf"), request("decoded")]);
          const parse = (bytes) =>
            JSON.parse(
              new TextDecoder().decode(
                bytes.subarray(4, 4 + new DataView(bytes.buffer).getUint32(0, true)),
              ),
            );
          return [
            parse(raw).messages.length,
            parse(decoded).messages.length,
            parse(decoded).messages[0].message.label,
          ];
        } finally {
          await bridge.closeRecord(id);
        }
      });
      console.log("Transferred Record batches", transfer);
      assert.deepEqual(transfer, [960, 960, "point-0"]);
    }
    const result = await page.evaluate(async () => {
      const files = Array.from(document.querySelector("#test-native").files);
      const bridge = window.desktopMedia;
      let disconnect = false;
      const player = new window.TestPlayer.NativePlayer(files, {
        ...bridge,
        requestPlayback: async (id, command, ...args) => {
          if (disconnect) {
            disconnect = false;
            await bridge.closeRecord(id);
          }
          return await bridge.requestPlayback(id, command, ...args);
        },
      });
      try {
        const states = [];
        let notify;
        player.setListener(async (state) => {
          states.push(state);
          notify?.();
        });
        async function wait(check) {
          for (;;) {
            const s = states.at(-1);
            if (s?.presence === "ERROR") {
              throw new Error(JSON.stringify(s.alerts));
            }
            if (s?.activeData && check(s.activeData)) {
              return s;
            }
            await new Promise((resolve, reject) => {
              const timer = setTimeout(() => reject(new Error("Native playback timeout")), 8000);
              notify = () => {
                clearTimeout(timer);
                resolve();
              };
            });
          }
        }
        const topics = ["/demo/point", "/demo/status"];
        player.setSubscriptions(topics.map((topic) => ({ topic })));
        const initial = await wait(() => true);
        for (const nsec of [200000000, 700000000, 500000000]) {
          player.seekPlayback({ sec: 1700000000, nsec });
        }
        const seek = await wait((s) => s.currentTime.nsec === 500000000);
        player.setPlaybackSpeed(2);
        player.playUntil({ sec: 1700000000, nsec: 900000000 });
        const stopped = await wait((s) => s.currentTime.nsec === 900000000 && !s.isPlaying);
        let count = 0;
        for await (const row of player.getBatchIterator("/demo/point")) {
          if (row.type === "message-event") {
            count++;
          }
        }
        const abort = new AbortController();
        let rawCount = 0;
        for await (const row of player.getRawBatchIterator("/demo/point", {
          abort: abort.signal,
        })) {
          if (row.type === "message-event") {
            if (
              !(row.msgEvent.message instanceof Uint8Array) ||
              row.msgEvent.message.length !== row.msgEvent.sizeInBytes
            ) {
              throw new Error("Missing raw bytes");
            }
            rawCount++;
            abort.abort();
          }
        }
        if (rawCount !== 1) {
          throw new Error("Raw iterator did not stop");
        }
        disconnect = true;
        player.startPlayback();
        await wait((s) => s.isPlaying);
        if (!states.some((s) => s.presence === "RECONNECTING")) {
          throw new Error("Missing reconnect");
        }
        player.pausePlayback();
        await wait((s) => !s.isPlaying);
        return {
          count,
          topics: initial.activeData.topics.length,
          bytes: seek.progress.memoryInfo["Native Record cache"],
          label: seek.activeData.messages.at(-1).message.label,
          bigint: typeof seek.activeData.messages[0].message.count,
          speed: stopped.activeData.speed,
          noCacheBar: states.every((s) => s.progress.fullyLoadedFractionRanges == undefined),
          noBlocks: states.every((s) => s.progress.messageCache == null),
        };
      } finally {
        player.close();
      }
    });
    console.log(result);
    assert.ok(result.bytes > 0);
    assert.deepEqual(
      { ...result, bytes: 0 },
      {
        count: 15,
        topics: 2,
        bytes: 0,
        label: "point-5",
        bigint: "bigint",
        speed: 2,
        noCacheBar: true,
        noBlocks: true,
      },
    );
  } finally {
    await app.close();
  }
}
void smoke();
