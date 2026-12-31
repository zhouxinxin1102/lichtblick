// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { viewerUrl } from "./routes";
import type { ViewerRequest, WorkbenchOptions } from "./types";

const TIMEOUT_MS = 60_000;
const READY = "lichtblick-viewer-ready";
const REQUEST = "lichtblick-viewer-request";

export class ViewerPopupBlockedError extends Error {
  public constructor() {
    super("Browser blocked the new Viewer tab");
  }
}

export function openWebViewer(request: ViewerRequest): Promise<void> {
  const id = crypto.randomUUID();
  const url = viewerUrl(new URL(window.location.href), id);
  const target = window.open(url.href, "_blank");
  if (!target) {
    return Promise.reject(new ViewerPopupBlockedError());
  }
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      window.removeEventListener("message", receive);
      window.clearTimeout(timer);
    };
    const receive = (event: MessageEvent) => {
      if (
        event.source !== target ||
        event.origin !== url.origin ||
        event.data?.type !== READY ||
        event.data?.id !== id
      ) {
        return;
      }
      cleanup();
      try {
        // Structured-clone File/handle objects, not their contents. No credentials in the
        // new URL and no persistent staging of recordings in IndexedDB.
        target.postMessage({ type: REQUEST, id, request }, url.origin);
        resolve();
      } catch (error) {
        reject(error);
      }
    };
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error("New Viewer did not become ready"));
    }, TIMEOUT_MS);
    window.addEventListener("message", receive);
  });
}

let initialRequest: Promise<ViewerRequest | undefined> | undefined;
export function receiveWebViewer(): Promise<ViewerRequest | undefined> {
  // Stable across React effects (including StrictMode).
  return (initialRequest ??= new Promise((resolve, reject) => {
    const url = new URL(window.location.href);
    const id = url.searchParams.get("viewerLaunch");
    const parent = window.opener as Window | null;
    if (!id) {
      resolve(undefined);
      return;
    }
    const cleanup = () => {
      window.removeEventListener("message", receive);
      window.clearTimeout(timer);
      const currentUrl = new URL(window.location.href);
      currentUrl.searchParams.delete("viewerLaunch");
      window.history.replaceState(undefined, "", currentUrl.href);
      window.opener = null;
    };
    const receive = (event: MessageEvent) => {
      if (
        event.source !== parent ||
        event.origin !== url.origin ||
        event.data?.type !== REQUEST ||
        event.data?.id !== id ||
        typeof event.data?.request?.sourceId !== "string"
      ) {
        return;
      }
      cleanup();
      resolve(event.data.request as ViewerRequest);
    };
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error("Viewer launch expired; reopen the source from the console"));
    }, TIMEOUT_MS);
    window.addEventListener("message", receive);
    if (!parent) {
      cleanup();
      reject(new Error("Viewer launch expired; reopen the source from the console"));
      return;
    }
    parent.postMessage({ type: READY, id }, url.origin);
  }));
}

// Switch routes without reloading the document or transferring local file access to another tab.
export function enterLocalFileViewer(): void {
  const current = new URL(window.location.href);
  const url = viewerUrl(current);
  window.history.replaceState(window.history.state, "", url.href);
  if (current.hash !== url.hash) {
    window.dispatchEvent(
      new HashChangeEvent("hashchange", {
        oldURL: current.href,
        newURL: url.href,
      }),
    );
  }
}

export const webWorkbench: WorkbenchOptions = {
  openViewer: openWebViewer,
  enterLocalFileViewer,
  receiveViewer: receiveWebViewer,
};
