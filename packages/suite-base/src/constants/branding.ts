// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import defaults from "../../../../branding.json";

export type Branding = Readonly<{
  name: string;
  logoUrl: string;
  wordmarkUrl: string;
  faviconUrl: string;
}>;

declare const LICHTBLICK_BRANDING: unknown;

declare global {
  interface Window {
    LICHTBLICK_BRANDING?: unknown;
  }
}

/** Ignore invalid fields and unknown keys; never interpolate deployment config as HTML. */
export function resolveBranding(...overrides: unknown[]): Branding {
  const result = {
    name: defaults.name,
    logoUrl: defaults.logoUrl,
    wordmarkUrl: defaults.wordmarkUrl,
    faviconUrl: defaults.faviconUrl,
  };
  for (const override of overrides) {
    if (typeof override !== "object" || override == undefined) {
      continue;
    }
    for (const key of Object.keys(result) as (keyof Branding)[]) {
      const value = (override as Record<string, unknown>)[key];
      if (typeof value !== "string") {
        continue;
      }
      const trimmed = value.trim();
      if (key === "name") {
        if (trimmed.length > 0) {
          result.name = trimmed;
        }
      } else if (
        trimmed === "" ||
        /^(https?:|data:image\/)/i.test(trimmed) ||
        (!/^[a-z][a-z\d+.-]*:/i.test(trimmed) && !trimmed.startsWith("//"))
      ) {
        result[key] = trimmed;
      }
    }
  }
  // A single supplied logo can also serve as the browser tab icon.
  result.faviconUrl ||= result.logoUrl;
  return Object.freeze(result);
}

/** Configuration is captured once, before the application starts. */
export const APP_BRANDING = resolveBranding(
  typeof LICHTBLICK_BRANDING === "undefined" ? undefined : LICHTBLICK_BRANDING,
  Reflect.get(globalThis, "LICHTBLICK_BRANDING"),
);
