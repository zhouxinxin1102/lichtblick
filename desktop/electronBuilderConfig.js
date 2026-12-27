// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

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
module.exports = electronBuilderConfig;
