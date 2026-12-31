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
    entryPoints: ["packages/suite-base/src/players/NativePlayer.ts"],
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
    const result = await page.evaluate(async () => {
      const files = Array.from(document.querySelector("#test-native").files);
      const player = new window.TestPlayer.NativePlayer(files, window.desktopMedia);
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
            if (s?.presence === "ERROR") {throw new Error(JSON.stringify(s.alerts));}
            if (s?.activeData && check(s.activeData)) {return s;}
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
        player.seekPlayback({ sec: 1700000000, nsec: 500000000 });
        const seek = await wait((s) => s.currentTime.nsec === 500000000);
        player.setPlaybackSpeed(2);
        player.playUntil({ sec: 1700000000, nsec: 900000000 });
        const stopped = await wait((s) => s.currentTime.nsec === 900000000 && !s.isPlaying);
        let count = 0;
        for await (const row of player.getBatchIterator("/demo/point")) {
          if (row.type === "message-event") {count++;}
        }
        player.startPlayback();
        await wait((s) => s.isPlaying);
        player.pausePlayback();
        await wait((s) => !s.isPlaying);
        return {
          count,
          topics: initial.activeData.topics.length,
          bytes: seek.progress.memoryInfo["Native Record cache"],
          label: seek.activeData.messages.at(-1).message.label,
          bigint: typeof seek.activeData.messages[0].message.count,
          speed: stopped.activeData.speed,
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
        noBlocks: true,
      },
    );
  } finally {
    await app.close();
  }
}
void smoke();
