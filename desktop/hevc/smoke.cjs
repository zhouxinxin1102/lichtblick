// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0
// Usage: node desktop/hevc/smoke.cjs <packaged executable> <fixture.mcap>
const { McapIndexedReader, TempBuffer } = require("@mcap/core");
const esbuild = require("esbuild");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { _electron } = require("playwright");

async function smoke() {
  const [, , executablePath, fixture] = process.argv;
  const reader = await McapIndexedReader.Initialize({
    readable: new TempBuffer(fs.readFileSync(fixture)),
  });
  const frames = [];
  for await (const event of reader.readMessages()) {
    frames.push(JSON.parse(Buffer.from(event.data).toString()));
  }
  assert.equal(frames.length, 6);
  const compiled = await esbuild.build({
    entryPoints: [
      "packages/suite-base/src/panels/ThreeDeeRender/renderables/Images/ImageRenderable.ts",
    ],
    alias: { "@lichtblick/suite-base": path.resolve("packages/suite-base/src") },
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    globalName: "MediaTest",
    define: {
      __filename: '"ImageRenderable.ts"',
      global: "globalThis",
      ReactNull: "null",
      "process.env.NODE_ENV": '"production"',
    },
  });
  const temp = fs.mkdtempSync("/tmp/desktop-media-");
  const directory = path.join(temp, "files");
  fs.mkdirSync(directory);
  fs.copyFileSync(fixture, path.join(directory, "camera.mcap"));
  const app = await _electron.launch({
    executablePath: path.resolve(executablePath),
    args: ["--disable-gpu", "--no-sandbox", "--user-data-dir=" + path.join(temp, "profile")],
  });
  try {
    const page = await app.firstWindow();
    page.on("pageerror", (error) => console.error(error));
    console.log("window ready");
    await page.waitForFunction(() => window.desktopMedia != null);
    await page.waitForSelector("#electron-open-file-input", { state: "attached" });
    assert.ok(await app.evaluate(({ app }) => app.isPackaged));
    console.log("bridge ready");
    await app.evaluate(({ dialog }, folder) => {
      dialog.showErrorBox = (title, details) => console.error(title, details);
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    }, directory);
    console.log("testing file bridge");
    const opened = await page.evaluate(async () => {
      const media = window.desktopMedia;
      const grant = await media.choose();
      const names = await media.list(grant.id, []);
      await media.open(grant.id, ["camera.mcap"]);
      return [names, document.querySelector("#electron-open-file-input").files[0]?.name];
    });
    assert.deepEqual(opened, [[{ name: "camera.mcap", directory: false }], "camera.mcap"]);
    // Inject only the test entry point, leaving the packaged preload, IPC and decoder intact.
    await page.evaluate(compiled.outputFiles[0].text + "\nwindow.MediaTest = MediaTest;");
    console.log("testing video");
    const results = await page.evaluate(async (messages) => {
      const { ImageRenderable, IMAGE_RENDERABLE_DEFAULT_SETTINGS } = window.MediaTest;
      const errors = [];
      const noop = () => {};
      const renderer = {
        normalizeFrameId: (x) => x,
        queueAnimationFrame: noop,
        settings: {
          errors: {
            add: (_p, _k, m) => errors.push(m),
            remove: noop,
            removeFromTopic: noop,
            addToTopic: noop,
          },
        },
      };
      const images = messages.map((m) => ({
        ...m,
        data: Uint8Array.from(atob(m.data), (c) => c.charCodeAt(0)),
      }));
      // Exercise the unsupported-profile path, even on a host with HEVC acceleration.
      if (window.VideoDecoder) {
        window.VideoDecoder.isConfigSupported = async () => ({ supported: false });
      }
      const outputs = [];
      for (const imageMode of [true, false]) {
        const r = new ImageRenderable("/camera", renderer, {
          settings: { ...IMAGE_RENDERABLE_DEFAULT_SETTINGS },
          topic: "/camera",
          settingsPath: imageMode ? ["imageMode", "imageTopic"] : ["topics", "/camera"],
          firstMessageTime: 0n,
        });
        if (imageMode) {
          r.setRenderBehindScene();
        }
        async function render(i) {
          r.setImage(images[i]);
          r.flushPendingDecodes();
          await r.settleVideoDecodes();
          if (errors.length) {
            throw Error(errors.join("; "));
          }
          const bitmap = r.getDecodedImage();
          const canvas = new OffscreenCanvas(96, 64);
          const ctx = canvas.getContext("2d");
          ctx.drawImage(bitmap, 0, 0);
          const hash = ctx
            .getImageData(0, 0, 96, 64)
            .data.reduce((acc, v) => (Math.imul(acc, 31) + v) | 0, 0);
          return [r.videoPlayer.lastVideoFrame.timestamp, hash];
        }
        const sequence = [];
        for (let i = 0; i < 6; i++) {
          sequence.push(await render(i));
        }
        await new Promise((resolve) => setTimeout(resolve, 80));
        if (r.videoPlayer.lastVideoFrame.timestamp !== 1000000) {
          throw Error("pause changed frame");
        }
        r.resetVideoForSeek();
        sequence.push(await render(1));
        r.resetVideoForSeek();
        await render(3);
        sequence.push(await render(4));
        r.dispose();
        outputs.push(sequence);
      }
      return outputs;
    }, frames);
    assert.deepEqual(results[0], results[1]);
    for (const result of results) {
      assert.deepEqual(
        result.map(([t]) => t),
        [0, 200000, 400000, 600000, 800000, 1000000, 200000, 800000],
      );
      assert.equal(new Set(result.map(([, h]) => h)).size, 6);
      assert.deepEqual(result[6], result[1]);
      assert.deepEqual(result[7], result[4]);
    }
    console.log("HEVC shared Image and 3D renderable playback/seek checks passed", results[0]);
  } finally {
    await app.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
smoke().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
