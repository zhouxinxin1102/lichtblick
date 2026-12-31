// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { consoleHash, consoleSection, isViewerPage, viewerUrl } from "./routes";

describe("workbench routes", () => {
  it("defaults to the console and supports console navigation", () => {
    expect(isViewerPage(new URL("https://example.com/app"))).toBe(false);
    expect(consoleSection(consoleHash("layouts"))).toBe("layouts");
    expect(consoleSection("#/console/unknown")).toBe("home");
  });

  it("keeps explicit Viewer routes and legacy deep links", () => {
    expect(isViewerPage(new URL("https://example.com/app#/viewer"))).toBe(true);
    expect(isViewerPage(new URL("https://example.com/app?ds=remote-file"))).toBe(true);
    expect(
      isViewerPage(new URL("file:///app/index.html"), ["lichtblick://open?mcap-bundle=123"]),
    ).toBe(true);
  });

  it("does not copy an existing session into a new Viewer", () => {
    const url = viewerUrl(
      new URL(
        "https://example.com/app?ds=remote-file&ds.url=secret&time=1&layoutId=old&openIn=desktop&custom=keep#/console",
      ),
      "token",
    );
    expect(url.hash).toBe("#/viewer");
    expect([...url.searchParams.entries()]).toEqual([
      ["custom", "keep"],
      ["viewerLaunch", "token"],
    ]);
  });
});
