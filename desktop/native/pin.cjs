// SPDX-License-Identifier: MPL-2.0
// Maintainer command. Desktop builds never discover or upgrade versions.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const tag = process.argv[2];
if (!/^native-v\d+\.\d+\.\d+$/.test(tag)) {
  throw new Error("Usage: node desktop/native/pin.cjs native-vX.Y.Z");
}
const release = JSON.parse(
  execFileSync("gh", ["api", "repos/zhouxinxin1102/lichtblick/releases/tags/" + tag], {
    encoding: "utf8",
  }),
);
const sha256 = {};
for (const platform of ["darwin", "linux", "win32"]) {
  for (const arch of ["arm64", "x64"]) {
    const target = platform + "-" + arch;
    const asset = release.assets.find((item) => item.name === target + ".tar.gz");
    if (!/^sha256:[0-9a-f]{64}$/.test(asset?.digest ?? "")) {
      throw new Error("Missing GitHub archive or digest: " + target);
    }
    sha256[target] = asset.digest.slice(7);
  }
}
fs.writeFileSync(
  path.join(__dirname, "prebuilt.json"),
  JSON.stringify({ tag, sha256 }, null, 2) + "\n",
);
