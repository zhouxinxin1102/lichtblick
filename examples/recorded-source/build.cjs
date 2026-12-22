// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

const fs = require("node:fs");
const path = require("node:path");
const JSZip = require("jszip");

async function build() {
  const zip = new JSZip();
  const registration = {
    apiVersion: 1,
    id: "demo",
    displayName: "Recorded HTTP demo",
    description: "Open the public synthetic recording",
    fields: [
      { id: "endpoint", label: "Endpoint", placeholder: "http://127.0.0.1:8791" },
      { id: "recording", label: "Recording ID", placeholder: "demo" },
    ],
    workerSource: fs.readFileSync(path.join(__dirname, "worker.cjs"), "utf8"),
  };
  zip.file(
    "package.json",
    JSON.stringify({
      publisher: "example",
      name: "recorded-http",
      displayName: "Recorded HTTP demo",
      version: "1.0.0",
      main: "./dist/extension.js",
    }),
  );
  zip.file(
    "dist/extension.js",
    "module.exports.activate = ctx => ctx.registerRecordedSource(" +
      JSON.stringify(registration) +
      ");",
  );
  return await zip.generateAsync({ type: "uint8array" });
}
if (require.main === module) build().then((bytes) => fs.writeFileSync("recorded-http.foxe", bytes));
module.exports = build;
