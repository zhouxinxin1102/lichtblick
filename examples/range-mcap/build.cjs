// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

const esbuild = require("esbuild");
const JSZip = require("jszip");
const fs = require("node:fs/promises");
const path = require("node:path");

async function buildWorker() {
  const bundle = await esbuild.build({
    entryPoints: [path.join(__dirname, "worker.ts")],
    bundle: true,
    write: false,
    platform: "browser",
    format: "cjs",
    target: "es2022",
    define: { process: "undefined" },
    // The Emscripten wrappers contain Node-only branches. In this browser
    // bundle the embedded WASM bytes are used without filesystem access.
    external: ["fs", "path"],
    plugins: [
      {
        name: "embedded-wasm",
        setup(build) {
          // Pass bytes to the Emscripten factories directly. The worker does
          // not need fetch, a document URL or a second file to load its codecs.
          build.onLoad(
            { filter: /[\\/](wasm-zstd|wasm-lz4)\.js$|wasm-bz2[\\/]wasm[\\/]module\.js$/ },
            async ({ path: filename }) => {
              const contents = await fs.readFile(filename, "utf8");
              const wasmName = path.basename(filename, ".js") + ".wasm";
              return {
                contents:
                  contents +
                  `
const embeddedFactory = module.exports;
module.exports = () => {
  const dataUrl = require("./${wasmName}");
  const wasmBinary = Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(",") + 1)), char => char.charCodeAt(0));
  return embeddedFactory({ wasmBinary });
};
`,
              };
            },
          );
          build.onLoad({ filter: /\.wasm$/ }, async ({ path: filename }) => {
            const base64 = (await fs.readFile(filename)).toString("base64");
            return {
              contents: `module.exports = "data:application/octet-stream;base64,${base64}";`,
            };
          });
        },
      },
    ],
  });
  return bundle.outputFiles[0].text;
}

async function build() {
  const zip = new JSZip();
  const displayName = "Remote MCAP shards";
  zip.file(
    "package.json",
    JSON.stringify({
      publisher: "example",
      name: "range-mcap",
      displayName,
      version: "1.0.0",
      main: "./dist/extension.js",
    }),
  );
  zip.file(
    "dist/extension.js",
    "const registration = " +
      JSON.stringify({
        apiVersion: 1,
        id: "range-mcap",
        displayName,
        description: "Play indexed MCAP objects together on one timeline",
        fields: [
          {
            id: "endpoint",
            label: "OSS Range service origin",
            urlPersistence: "origin",
            placeholder: "http://127.0.0.1:8792",
          },
          {
            id: "objects",
            label: "Object references (one per line)",
            multiline: true,
            placeholder: "cos://demo/left",
          },
        ],
        workerSource: await buildWorker(),
      }) +
      "; registration.fields[1].urlPersistence = { validate: " +
      publicObjectReferences.toString() +
      " }; module.exports.activate = ctx => ctx.registerRecordedSource(registration);",
  );
  return await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

function publicObjectReferences(value) {
  const references = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return (
    references.length > 0 &&
    references.every((reference) => /^cos:\/\/[^/\s?#]+\/.+$/.test(reference))
  );
}

if (require.main === module) {
  build()
    .then((bytes) => fs.writeFile(process.argv[2] ?? "range-mcap.foxe", bytes))
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
module.exports = { build, buildWorker };
