// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-License-Identifier: MPL-2.0
// Memory-constrained builders run each compiler separately and type-check outside webpack.
require("ts-node/register/transpile-only");
const configs = require("../webpack.config.ts").default;

module.exports = (env, argv) => {
  const config = configs[Number(process.env.NATIVE_BUILD_TARGET)](env, argv);
  config.devtool = false;
  config.plugins = config.plugins.filter(
    (plugin) => plugin.constructor.name !== "ForkTsCheckerWebpackPlugin",
  );
  return config;
};
