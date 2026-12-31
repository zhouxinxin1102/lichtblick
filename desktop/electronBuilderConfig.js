// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

const { Arch } = require("builder-util");
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const {
  makeElectronBuilderConfig,
} = require("@lichtblick/suite-desktop/src/electronBuilderConfig");

const branding = require("../branding.json");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const electronBuilderConfig = makeElectronBuilderConfig({
  appPath: path.resolve(__dirname, ".webpack"),
});
electronBuilderConfig.productName = process.env.BRAND_NAME?.trim() || branding.name;
if (electronBuilderConfig.appx != undefined) {
  electronBuilderConfig.appx.displayName = electronBuilderConfig.productName;
}
const iconDirectory =
  process.env.BRAND_DESKTOP_ICON_DIRECTORY?.trim() || branding.desktopIconDirectory;
if (iconDirectory) {
  const icons = path.resolve(__dirname, "..", iconDirectory);
  electronBuilderConfig.icon = path.join(icons, "icon.icns");
  electronBuilderConfig.mac.icon = path.join(icons, "icon.icns");
  electronBuilderConfig.win.icon = path.join(icons, "icon.ico");
  electronBuilderConfig.linux.icon = path.join(icons, "icon.png");
}
// Build on a matching Linux host. Cross builds can supply the target directory in advance.
electronBuilderConfig.beforePack = async ({ electronPlatformName, arch }) => {
  const nativeDir = path.join(__dirname, "native/dist", electronPlatformName + "-" + Arch[arch]);
  const nativeFile = path.join(
    nativeDir,
    electronPlatformName === "win32" ? "lichtblick-record.exe" : "lichtblick-record",
  );
  if (process.platform === electronPlatformName && process.arch === Arch[arch]) {
    execFileSync(process.execPath, [path.join(__dirname, "native/build.cjs")], {
      stdio: "inherit",
    });
  }
  if (!fs.existsSync(nativeFile)) {
    throw new Error("Missing target NativePlayer: " + nativeFile);
  }
  if (electronPlatformName !== "linux") {
    return;
  }
  const target = Arch[arch];
  const helper = path.join(__dirname, "hevc/dist", "linux-" + target, "decoder");
  if (!fs.existsSync(helper)) {
    if (process.platform === "linux" && process.arch === target) {
      execFileSync("bash", [path.join(__dirname, "hevc/build.sh")], { stdio: "inherit" });
    } else {
      console.warn(
        "No native HEVC helper for linux-" + target + ". Only WebCodecs will be available.",
      );
    }
  }
};
electronBuilderConfig.linux.extraResources = [
  { from: path.join(__dirname, "hevc/dist/linux-${arch}"), to: "hevc" },
];
for (const [key, platform] of [
  ["linux", "linux"],
  ["mac", "darwin"],
  ["win", "win32"],
]) {
  const settings = (electronBuilderConfig[key] ??= {});
  settings.extraResources ??= [];
  settings.extraResources.push({
    from: path.join(__dirname, "native/dist", platform + "-${arch}"),
    to: "native",
  });
}
module.exports = electronBuilderConfig;
