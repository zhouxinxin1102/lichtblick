// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import defaults from "../../branding.json";

/** Read after dotenv initialization. Only public, non-secret values belong here. */
export function getBuildBranding(): {
  name: string;
  logoUrl: string;
  wordmarkUrl: string;
  faviconUrl: string;
} {
  const value = (key: string, fallback: string): string => {
    const configured = process.env[key]?.trim();
    return configured == undefined || configured === "" ? fallback : configured;
  };
  return {
    name: value("BRAND_NAME", defaults.name),
    logoUrl: value("BRAND_LOGO_URL", defaults.logoUrl),
    wordmarkUrl: value("BRAND_WORDMARK_URL", defaults.wordmarkUrl),
    faviconUrl: value("BRAND_FAVICON_URL", defaults.faviconUrl),
  };
}
