// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

export const CONSOLE_SECTIONS = ["home", "recent", "layouts", "files", "connections"] as const;
export type ConsoleSection = (typeof CONSOLE_SECTIONS)[number];

export function isConsoleSection(value: string): value is ConsoleSection {
  return CONSOLE_SECTIONS.some((section) => section === value);
}

export function consoleSection(hash: string): ConsoleSection {
  const section = hash.slice("#/console/".length);
  return hash.startsWith("#/console/") && isConsoleSection(section) ? section : "home";
}

export function consoleHash(section: ConsoleSection): string {
  return section === "home" ? "#/console" : `#/console/${section}`;
}

export function isViewerPage(url: URL, deepLinks: readonly string[] = []): boolean {
  if (url.hash === "#/viewer") {
    return true;
  }
  // Existing deep links remain direct Viewer entries, even without the new hash route.
  const hasDataState = (candidate: URL) =>
    ["ds", "layoutUrl", "layoutId", "mcap-bundle", "time"].some((key) =>
      candidate.searchParams.has(key),
    );
  if (hasDataState(url)) {
    return true;
  }
  return deepLinks.some((link) => {
    try {
      return hasDataState(new URL(link));
    } catch {
      return false;
    }
  });
}

export function viewerUrl(current: URL, launchId?: string): URL {
  const url = new URL(current.href);
  for (const key of [...url.searchParams.keys()]) {
    if (
      key.startsWith("ds.") ||
      ["ds", "layoutUrl", "layoutId", "mcap-bundle", "time", "viewerLaunch", "openIn"].includes(key)
    ) {
      url.searchParams.delete(key);
    }
  }
  url.hash = "#/viewer";
  if (launchId != undefined) {
    url.searchParams.set("viewerLaunch", launchId);
  }
  return url;
}
