// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { rememberRecordBytes } from "../desktopMedia";

export function unpack<T>(packet: Uint8Array, session?: string, token?: string): T {
  const end = 4 + new DataView(packet.buffer, packet.byteOffset, packet.length).getUint32(0, true);
  if (end > packet.length) {
    throw new Error("Truncated native metadata");
  }
  // Keep JSON.parse on V8's fast path. Visit containers only, avoiding
  // a reviver callback and descriptor lookup for every primitive field.
  function restore(v: unknown): unknown {
    if (v == null || typeof v !== "object") {
      return v;
    }
    if ("$bytes" in v) {
      const [offset, len] = v.$bytes as [number, number];
      if (
        !Number.isSafeInteger(offset) ||
        !Number.isSafeInteger(len) ||
        offset < 0 ||
        len < 0 ||
        offset + len > packet.length - end
      ) {
        throw new Error("Invalid native byte range");
      }
      // A sole large payload can own the packet. Never share a detachable
      // backing buffer across sibling messages or retain it for a tiny field.
      const bytes =
        len >= 65536 && offset === 0 && len === packet.length - end
          ? packet.subarray(end)
          : packet.slice(end + offset, end + offset + len);
      if (session && token && len >= 4096) {
        rememberRecordBytes(bytes, { session, token, offset: end + offset, length: len });
      }
      return bytes;
    }
    if ("$int" in v) {
      return BigInt(v.$int as string);
    }
    if ("$map" in v) {
      return Object.fromEntries(restore(v.$map) as [string, unknown][]);
    }
    if ("$float" in v) {
      return v.$float === "inf" ? Infinity : v.$float === "-inf" ? -Infinity : NaN;
    }
    if (Array.isArray(v)) {
      const items: unknown[] = v;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item != null && typeof item === "object") {
          items[i] = restore(item);
        }
      }
    } else {
      const fields = v as Record<string, unknown>;
      for (const key of Object.keys(fields)) {
        const item = fields[key];
        if (item != null && typeof item === "object") {
          fields[key] = restore(item);
        }
      }
    }
    return v;
  }
  const value = restore(JSON.parse(new TextDecoder().decode(packet.subarray(4, end)))) as T & {
    error?: string;
  };
  if (value.error != undefined) {
    throw new Error(value.error);
  }
  return value;
}
