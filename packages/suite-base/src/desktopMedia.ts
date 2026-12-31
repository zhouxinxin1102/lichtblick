// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import type { JpegDecodeBridge } from "./players/IterablePlayer/Record/jpegDecodeTypes";

export type DirectoryGrant = { id: string; name: string };
export type MediaEntry = { name: string; directory: boolean };

type RecordRef = { session: string; token: string; offset: number; length: number };
const references = new WeakMap<Uint8Array, RecordRef>();

export function rememberRecordBytes(data: Uint8Array, ref: RecordRef): void {
  references.set(data, ref);
}

export async function decodeRecordVideo(
  bridge: DesktopMedia,
  id: string,
  data: Uint8Array,
): ReturnType<DesktopMedia["decode"]> {
  const ref = references.get(data);
  if (ref && bridge.decodeRecord && data.byteLength === ref.length) {
    const frame = await bridge.decodeRecord(id, ref);
    if (frame) {
      return frame;
    }
  }
  return await bridge.decode(id, data);
}

export type DesktopMedia = {
  jpegDecoder?: JpegDecodeBridge;
  requestPlayback?: (
    id: string,
    command: string,
    channel?: string,
    secret?: string,
  ) => Promise<{ packet: Uint8Array; token?: string }>;
  decodeRecord?: (
    id: string,
    ref: RecordRef,
  ) => Promise<Awaited<ReturnType<DesktopMedia["decode"]>> | undefined>;
  startRecord: (id: string, files: File[]) => Promise<Uint8Array>;
  requestRecord: (
    id: string,
    command: string,
    channel?: string,
    secret?: string,
  ) => Promise<Uint8Array>;
  closeRecord: (id: string) => Promise<void>;
  choose: () => Promise<DirectoryGrant | undefined>;
  list: (id: string, parts: string[]) => Promise<MediaEntry[]>;
  open: (id: string, parts: string[]) => Promise<void>;
  decode: (
    id: string,
    data: Uint8Array,
  ) => Promise<{
    width: number;
    height: number;
    pixels: Uint8Array;
    format?: "I420" | "NV12";
    bt709?: boolean;
  }>;
  close: (id: string) => Promise<void>;
};

export const desktopMedia = (globalThis as typeof globalThis & { desktopMedia?: DesktopMedia })
  .desktopMedia;

const streams = new Map<string, string>();
const listeners = new Set<() => void>();
export function reportDecoder(id: string, status: string | undefined): void {
  if (status == undefined) {
    streams.delete(id);
  } else {
    streams.set(id, status);
  }
  for (const listener of listeners) {
    listener();
  }
}

export function decoderStatus(): string {
  return [...new Set(streams.values())].join(" · ");
}

export function subscribeDecoders(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
