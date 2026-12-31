// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { open } from "fs/promises";
import nodeModule from "module";
import path from "path";

// This descriptor stays in the trusted main and preload worlds.
export type RecordSlot =
  | { kind: "linux"; pid: number; fd: number; dev: number; ino: number }
  | { kind: "windows"; name: string; addon: string };

type Reader = (name: string, buffer: ArrayBuffer) => ArrayBuffer | undefined;

export function loadReader(addon: string): Reader {
  const load = nodeModule.createRequire(path.resolve(addon));
  const reader: unknown = load(addon);
  if (typeof reader !== "function") {
    throw new Error("Windows slot reader unavailable");
  }
  return reader as Reader;
}

export async function readSlot(slot: RecordSlot, size: number): Promise<Uint8Array<ArrayBuffer>> {
  if (!Number.isInteger(size) || size < 4 || size > 128 * 1024 * 1024) {
    throw new Error("Invalid Record slot length");
  }
  const bytes = new Uint8Array(size);
  if (slot.kind === "windows") {
    if (loadReader(slot.addon)(slot.name, bytes.buffer) !== bytes.buffer) {
      throw new Error("Cannot map Record slot");
    }
  } else {
    const file = await open(`/proc/${slot.pid}/fd/${slot.fd}`, "r");
    try {
      // A late open after close must never read a recycled fd.
      const stat = await file.stat();
      if (stat.dev !== slot.dev || stat.ino !== slot.ino || !stat.isFile() || stat.size < size) {
        throw new Error("Expired Record mapping");
      }
      let offset = 0;
      while (offset < size) {
        const { bytesRead } = await file.read(bytes, offset, size - offset, offset);
        if (bytesRead === 0) {
          throw new Error("Truncated Record slot");
        }
        offset += bytesRead;
      }
    } finally {
      await file.close();
    }
  }
  return bytes;
}
