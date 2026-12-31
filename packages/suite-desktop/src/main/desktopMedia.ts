// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { randomUUID } from "crypto";
import { BrowserWindow, IpcMainInvokeEvent, WebContents, app, dialog } from "electron";
import { existsSync } from "fs";
import { realpath, stat } from "fs/promises";
import path from "path";

import { IterableJpegDecoder } from "./IterableJpegDecoder";
import { NativeRecordProcess } from "./NativeRecordProcess";
import { PersistentJpegDecoder } from "./PersistentJpegDecoder";
import { HevcDecoder } from "./hevcDecoder";
import injectFilesToOpen from "./injectFilesToOpen";
import { listMedia, resolveMediaFile } from "./mediaFiles";
import type { RecordSlot } from "../common/recordSlot";

export function registerDesktopMedia(
  win: BrowserWindow,
  entry: string,
  contents: WebContents = win.webContents,
): void {
  const jpegDirectory = app.isPackaged
    ? path.join(process.resourcesPath, "jpeg")
    : path.join(app.getAppPath(), "../jpeg/dist", process.platform + "-" + process.arch);
  // Prefer the persistent native service when it is packaged next to the FFmpeg tools; fall
  // back to the per-GOP CLI decoder otherwise. Both share the same strict decode contract.
  const jpeg: Pick<IterableJpegDecoder, "decode" | "cancel" | "close"> = existsSync(
    PersistentJpegDecoder.executable(jpegDirectory),
  )
    ? new PersistentJpegDecoder(jpegDirectory)
    : new IterableJpegDecoder(jpegDirectory);
  const sessions = new Map<string, HevcDecoder>();
  const records = new Map<string, NativeRecordProcess>();
  let generation = 0;
  let grant: { root: string; id: string } | undefined;
  function reset() {
    ++generation;
    jpeg.close();
    for (const session of records.values()) {
      session.close();
    }
    records.clear();
    grant = undefined;
    for (const decoder of sessions.values()) {
      decoder.close();
    }
    sessions.clear();
  }
  contents.on("destroyed", reset);
  contents.on("render-process-gone", reset);
  contents.on("did-navigate", reset);
  function check(event: IpcMainInvokeEvent) {
    const frame = event.senderFrame;
    if (
      !frame ||
      frame !== contents.mainFrame ||
      new URL(frame.url).pathname !== new URL(entry).pathname ||
      new URL(frame.url).origin !== new URL(entry).origin
    ) {
      throw new Error("Access denied");
    }
  }
  contents.ipc.handle("jpeg:decode", async (event, id, codec, packets) => {
    check(event);
    return await jpeg.decode(id, codec, packets);
  });
  contents.ipc.handle("jpeg:cancel", (event, id) => {
    check(event);
    if (typeof id === "string") {
      jpeg.cancel(id);
    }
  });
  contents.ipc.handle("record:start", async (event, id: string, files: string[]) => {
    check(event);
    const epoch = generation;
    if (
      typeof id !== "string" ||
      id.length > 64 ||
      !Array.isArray(files) ||
      files.length === 0 ||
      files.length > 512
    ) {
      throw new Error("Invalid Record session");
    }
    for (const file of files) {
      if (
        typeof file !== "string" ||
        !path.isAbsolute(file) ||
        !/\.record(?:\.\d+(?:\.\d{14})?)?$/i.test(file) ||
        !(await stat(file)).isFile()
      ) {
        throw new Error(
          "Open a local Record by dragging it into the window or using the folder browser",
        );
      }
    }
    check(event);
    if (epoch !== generation || records.has(id) || records.size >= 4) {
      throw new Error("Stale or duplicate Record session");
    }
    const dir = app.isPackaged
      ? path.join(process.resourcesPath, "native")
      : path.join(app.getAppPath(), "../native/dist", process.platform + "-" + process.arch);
    const session = new NativeRecordProcess(
      path.join(dir, process.platform === "win32" ? "lichtblick-record.exe" : "lichtblick-record"),
      files,
    );
    records.set(id, session);
    return await session.request();
  });
  contents.ipc.handle(
    "record:request",
    async (event, id: string, command: string, mode?: "playback" | "range") => {
      check(event);
      const session = records.get(id);
      if (
        !session ||
        typeof command !== "string" ||
        command.length > 1024 * 1024 ||
        /[\r\n]/.test(command)
      ) {
        throw new Error("Invalid Record request");
      }
      // Linux FFmpeg sessions retain a main-process snapshot to reuse compressed input.
      const direct =
        mode === "range" ||
        (mode === "playback" && (process.platform !== "linux" || sessions.size === 0));
      let lease: { slot: RecordSlot; size: number; token: string } | undefined;
      const packet = await session.request(
        command,
        direct
          ? (slot, size, token) => {
              lease = { slot, size, token };
            }
          : undefined,
      );
      if (lease) {
        return lease;
      }
      return mode === "playback" ? { packet, token: session.retain(packet) } : packet;
    },
  );
  contents.ipc.handle(
    "record:release",
    async (event, id: string, token: string, result: "read" | "fallback") => {
      check(event);
      const session = records.get(id);
      if (!session) {
        throw new Error("Closed Record session");
      }
      return await session.release(token, result);
    },
  );
  contents.ipc.handle("record:close", (event, id: string) => {
    check(event);
    records.get(id)?.close();
    records.delete(id);
  });
  contents.ipc.handle("media:choose", async (event) => {
    check(event);
    const result = await dialog.showOpenDialog(win, { properties: ["openDirectory"] });
    if (result.canceled || !result.filePaths[0]) {
      return undefined;
    }
    const root = await realpath(result.filePaths[0]);
    check(event);
    grant = { root, id: randomUUID() };
    return { id: grant.id, name: path.basename(root) || root };
  });
  function authorizedRoot(id: string): string {
    if (typeof id !== "string" || grant?.id !== id) {
      throw new Error("Directory grant expired");
    }
    return grant.root;
  }
  contents.ipc.handle("media:list", async (event, id: string, parts: string[]) => {
    check(event);
    return await listMedia(authorizedRoot(id), parts);
  });
  contents.ipc.handle("media:open", async (event, id: string, parts: string[]) => {
    check(event);
    const file = await resolveMediaFile(authorizedRoot(id), parts);
    check(event);
    authorizedRoot(id);
    await injectFilesToOpen(contents.debugger, [file]);
  });
  contents.ipc.handle("media:decode", async (event, id: string, data: Uint8Array) => {
    check(event);
    return await decode(id, data);
  });
  contents.ipc.handle(
    "media:decodeRecord",
    async (event, id: string, session: string, token: string, offset: number, length: number) => {
      check(event);
      const data = records.get(session)?.resolve(token, offset, length);
      return data ? await decode(id, data) : undefined;
    },
  );
  async function decode(id: string, data: Uint8Array) {
    if (
      typeof id !== "string" ||
      id.length > 64 ||
      !(data instanceof Uint8Array) ||
      data.length === 0 ||
      data.length > 16 * 1024 * 1024
    ) {
      throw new Error("Invalid HEVC request");
    }
    let decoder = sessions.get(id);
    if (!decoder) {
      if (sessions.size >= 16) {
        throw new Error("Too many HEVC streams");
      }
      const dir = app.isPackaged
        ? path.join(process.resourcesPath, "hevc")
        : path.join(app.getAppPath(), "../hevc/dist", process.platform + "-" + process.arch);
      decoder = new HevcDecoder(
        path.join(dir, process.platform === "win32" ? "decoder.exe" : "decoder"),
      );
      sessions.set(id, decoder);
    }
    try {
      return await decoder.decode(data);
    } catch (error) {
      decoder.close();
      if (sessions.get(id) === decoder) {
        sessions.delete(id);
      }
      throw error;
    }
  }
  contents.ipc.handle("media:close", (event, id: string) => {
    check(event);
    sessions.get(id)?.close();
    sessions.delete(id);
  });
}
