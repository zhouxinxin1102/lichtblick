// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import {
  BrowserWindow,
  IpcMainInvokeEvent,
  WebContents,
  WebContentsView,
  WebPreferences,
  shell,
} from "electron";
import { stat } from "fs/promises";
import path from "path";

import { APP_BAR_HEIGHT } from "@lichtblick/suite-base/src/components/AppBar/constants";
import type { DesktopViewerRequest, WorkbenchTabsState } from "../common/types";
import { encodeRendererArg } from "../common/rendererArgs";
import { registerDesktopMedia } from "./desktopMedia";
import injectFilesToOpen from "./injectFilesToOpen";

type Tab = {
  view: WebContentsView;
  title: string;
  request?: DesktopViewerRequest;
  pendingFiles: string[];
};

const owners = new Map<number, WorkbenchTabs>();
const hosts = new WeakMap<BrowserWindow, WorkbenchTabs>();

export class WorkbenchTabs {
  #tabs = new Map<number, Tab>();
  #activeId = 0;
  #closing = false;
  readonly #host: BrowserWindow;
  readonly #entry: string;
  readonly #preferences: WebPreferences;

  public constructor(host: BrowserWindow, entry: string, preferences: WebPreferences) {
    this.#host = host;
    this.#entry = entry;
    this.#preferences = preferences;
    hosts.set(host, this);
    this.#register(host.webContents);
    host.on("resize", () => this.#resize());
    host.on("closed", () => {
      this.#closing = true;
      for (const [id, tab] of this.#tabs) {
        owners.delete(id);
        if (!tab.view.webContents.isDestroyed()) {
          tab.view.webContents.close();
        }
      }
      this.#tabs.clear();
    });
  }

  public static forHost(host: BrowserWindow): WorkbenchTabs | undefined {
    return hosts.get(host);
  }

  public static forViewer(contents: WebContents): WorkbenchTabs | undefined {
    return owners.get(contents.id);
  }

  public get activeContents(): WebContents {
    return this.#tabs.get(this.#activeId)?.view.webContents ?? this.#host.webContents;
  }

  public async injectPendingFiles(contents: WebContents): Promise<void> {
    const tab = this.#tabs.get(contents.id);
    if (tab) {
      await injectFilesToOpen(contents.debugger, tab.pendingFiles);
    }
  }

  #state(): WorkbenchTabsState {
    return {
      activeId: this.#activeId,
      tabs: [...this.#tabs].map(([id, tab]) => ({ id, title: tab.title })),
    };
  }

  #publish(): void {
    if (!this.#closing && !this.#host.webContents.isDestroyed()) {
      this.#host.webContents.send("workbench:changed", this.#state());
    }
  }

  #resize(): void {
    const [width, height] = this.#host.getContentSize();
    const stripHeight = Math.round(APP_BAR_HEIGHT * this.#host.webContents.getZoomFactor());
    this.#tabs
      .get(this.#activeId)
      ?.view.setBounds({ x: 0, y: stripHeight, width, height: Math.max(0, height - stripHeight) });
  }

  #activate(id: number): void {
    if (id !== 0 && !this.#tabs.has(id)) {
      return;
    }
    const previous = this.#tabs.get(this.#activeId);
    if (previous) {
      this.#host.contentView.removeChildView(previous.view);
    }
    this.#activeId = id;
    const next = this.#tabs.get(id);
    if (next) {
      this.#host.contentView.addChildView(next.view);
      this.#resize();
    }
    this.activeContents.focus();
    this.#publish();
  }

  #close(id: number): void {
    const tab = this.#tabs.get(id);
    if (!tab) {
      return;
    }
    if (this.#activeId === id) {
      this.#activate(0);
    }
    this.#tabs.delete(id);
    owners.delete(id);
    if (!tab.view.webContents.isDestroyed()) {
      tab.view.webContents.close();
    }
    this.#publish();
  }

  #trusted(event: IpcMainInvokeEvent, contents: WebContents): void {
    const frame = event.senderFrame;
    const entry = new URL(this.#entry);
    if (!frame || frame !== contents.mainFrame) {
      throw new Error("Untrusted Viewer request");
    }
    const actual = new URL(frame.url);
    if (
      actual.protocol !== entry.protocol ||
      actual.origin !== entry.origin ||
      actual.pathname !== entry.pathname
    ) {
      throw new Error("Untrusted Viewer request");
    }
  }

  #register(contents: WebContents): void {
    const bind = <T extends unknown[], R>(channel: string, handler: (...args: T) => R) => {
      contents.ipc.handle(channel, (event, ...args: unknown[]) => {
        this.#trusted(event, contents);
        return handler(...(args as T));
      });
    };
    bind("workbench:open", async (request: DesktopViewerRequest) => {
      if (typeof request.sourceId !== "string" || request.sourceId.length > 128) {
        throw new Error("Invalid source");
      }
      if (request.paths != undefined) {
        if (
          !Array.isArray(request.paths) ||
          request.paths.length === 0 ||
          request.paths.length > 512
        ) {
          throw new Error("Invalid file selection");
        }
        for (const file of request.paths) {
          if (typeof file !== "string" || !path.isAbsolute(file) || !(await stat(file)).isFile()) {
            throw new Error("Invalid file selection");
          }
        }
      }
      await this.open(request);
    });
    bind("workbench:receive", () => {
      const tab = this.#tabs.get(contents.id);
      const request = tab?.request;
      if (tab) {
        tab.request = undefined;
      }
      return request?.paths ? undefined : request;
    });
    bind("workbench:get", () => this.#state());
    bind("workbench:activate", (id: number) => {
      if (contents === this.#host.webContents) {
        this.#activate(id);
      }
    });
    bind("workbench:close", (id: number) => {
      if (contents === this.#host.webContents) {
        this.#close(id);
      }
    });
  }

  public async open(request?: DesktopViewerRequest, deepLinks: string[] = []): Promise<void> {
    const view = new WebContentsView({
      webPreferences: {
        ...this.#preferences,
        additionalArguments: [
          ...(this.#preferences.additionalArguments ?? []).filter(
            (arg) => !arg.startsWith("--deepLinks="),
          ),
          encodeRendererArg("deepLinks", deepLinks),
          "--workbenchViewer=1",
        ],
      },
    });
    const contents = view.webContents;
    const id = contents.id;
    const files = request?.paths ?? [];
    const title = files.length > 0 ? path.basename(files[0]!) : (request?.sourceId ?? "Viewer");
    this.#tabs.set(id, { view, title, request, pendingFiles: [...files] });
    owners.set(id, this);
    this.#register(contents);
    registerDesktopMedia(this.#host, this.#entry, contents);
    const openExternal = (url: string) => {
      if (["https:", "http:", "mailto:"].includes(new URL(url).protocol)) {
        void shell.openExternal(url);
      }
    };
    contents.setWindowOpenHandler(({ url }) => {
      openExternal(url);
      return { action: "deny" };
    });
    contents.on("will-navigate", (event, url) => {
      const target = new URL(url);
      const entry = new URL(this.#entry);
      if (
        target.protocol !== entry.protocol ||
        target.origin !== entry.origin ||
        target.pathname !== entry.pathname
      ) {
        event.preventDefault();
        openExternal(url);
      }
    });
    contents.on("destroyed", () => {
      if (!this.#closing) {
        this.#close(id);
      }
    });
    contents.on("ipc-message", (_event, channel) => {
      if (channel === "reloadMainWindow") {
        contents.reload();
      }
    });
    this.#activate(id);
    const url = new URL(this.#entry);
    url.hash = "#/viewer";
    try {
      await contents.loadURL(url.href);
    } catch (error) {
      this.#close(id);
      throw error;
    }
  }
}
