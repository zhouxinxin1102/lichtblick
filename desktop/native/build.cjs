// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const cargo = path.join(
  os.homedir(),
  ".cargo",
  "bin",
  process.platform === "win32" ? "cargo.exe" : "cargo",
);
const target = path.join(__dirname, "target");
execFileSync(
  fs.existsSync(cargo) ? cargo : "cargo",
  ["build", "--locked", "--release", "--target-dir", target],
  {
    cwd: __dirname,
    stdio: "inherit",
    env: { ...process.env, CARGO_NET_GIT_FETCH_WITH_CLI: "true" },
  },
);
const name = process.platform === "win32" ? "lichtblick-record.exe" : "lichtblick-record";
const dir = path.join(__dirname, "dist", process.platform + "-" + process.arch);
fs.mkdirSync(dir, { recursive: true });
fs.copyFileSync(path.join(target, "release", name), path.join(dir, name));
if (process.platform === "win32") {
  fs.copyFileSync(
    path.join(target, "release", "record_slot.dll"),
    path.join(dir, "record_slot.node"),
  );
}
for (const file of ["NOTICE", "LICENSE"]) {
  fs.copyFileSync(
    path.resolve(__dirname, "../../packages/suite-base/src/players/IterablePlayer/Record", file),
    path.join(dir, file),
  );
}
