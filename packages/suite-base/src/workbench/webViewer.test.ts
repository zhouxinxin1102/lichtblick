/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { act, renderHook } from "@testing-library/react";

import { useViewerPage } from "./useViewerPage";
import {
  openWebViewer,
  receiveWebViewer,
  ViewerPopupBlockedError,
  webWorkbench,
} from "./webViewer";

describe("Viewer handoff", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    window.history.replaceState(undefined, "", "/");
  });

  it("opens a native tab without putting source connection parameters in its URL", async () => {
    const open = jest.spyOn(window, "open").mockReturnValue(window);
    const post = jest.spyOn(window, "postMessage").mockImplementation(() => {});
    const request = {
      sourceId: "remote-file",
      args: { type: "connection" as const, params: { url: "private-url" } },
    };
    const pending = openWebViewer(request);
    const [href, target] = open.mock.calls[0]!;
    expect(target).toBe("_blank");
    const url = new URL(String(href));
    const id = url.searchParams.get("viewerLaunch");
    expect(id).toBeTruthy();
    expect(url.href).not.toContain("private-url");
    expect(url.hash).toBe("#/viewer");

    const ready = (origin: string, token: string | null, source: Window | null) => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin,
          source,
          data: { type: "lichtblick-viewer-ready", id: token },
        }),
      );
    };
    ready("https://untrusted.example", id, window);
    ready(url.origin, "wrong", window);
    ready(url.origin, id, null);
    expect(post).not.toHaveBeenCalled();
    ready(url.origin, id, window);
    await pending;
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(
      { type: "lichtblick-viewer-request", id, request },
      url.origin,
    );
  });

  it("enters the Viewer in the current Web document without opening another tab", () => {
    window.history.replaceState({ existing: true }, "", "/?workspace=team#/console/recent");
    const open = jest.spyOn(window, "open");
    const { result } = renderHook(() => useViewerPage(webWorkbench));
    expect(result.current).toBe(false);

    act(() => webWorkbench.enterLocalFileViewer!());

    expect(result.current).toBe(true);
    expect(window.location.hash).toBe("#/viewer");
    expect(window.location.search).toBe("?workspace=team");
    expect(window.history.state).toEqual({ existing: true });
    expect(open).not.toHaveBeenCalled();
  });

  it("does not change Desktop console routing", () => {
    window.history.replaceState(undefined, "", "/#/console");
    const { result } = renderHook(() => useViewerPage({ openViewer: jest.fn() }));

    act(() => webWorkbench.enterLocalFileViewer!());

    expect(result.current).toBe(false);
  });

  it("reports a blocked popup", async () => {
    jest.spyOn(window, "open").mockReturnValue(null);
    await expect(openWebViewer({ sourceId: "sample" })).rejects.toBeInstanceOf(
      ViewerPopupBlockedError,
    );
  });

  it("accepts the one-shot handoff only from the opener and removes the launch token", async () => {
    window.history.replaceState(undefined, "", "/?viewerLaunch=test-token#/viewer");
    const opener = window;
    window.opener = opener;
    const post = jest.spyOn(opener, "postMessage").mockImplementation(() => {});
    const pending = receiveWebViewer();
    expect(receiveWebViewer()).toBe(pending);
    expect(post).toHaveBeenCalledWith(
      { type: "lichtblick-viewer-ready", id: "test-token" },
      window.location.origin,
    );
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: window.location.origin,
        source: opener,
        data: {
          type: "lichtblick-viewer-request",
          id: "test-token",
          request: { sourceId: "sample" },
        },
      }),
    );
    await expect(pending).resolves.toEqual({ sourceId: "sample" });
    expect(window.location.search).toBe("");
    expect(window.opener).toBeNull();
  });
});
