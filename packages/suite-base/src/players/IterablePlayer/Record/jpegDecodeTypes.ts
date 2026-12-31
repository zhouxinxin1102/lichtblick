// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

export const MAX_JPEG_GOP_PACKETS = 256;
export const MAX_JPEG_GOP_BYTES = 32 * 1024 * 1024;
export const MAX_JPEG_OUTPUT_BYTES = 48 * 1024 * 1024;
export type JpegCodec = "h264" | "hevc";

/** Results are indexed by input packet, never by presentation order. */
export type JpegDecodeBridge = {
  decode: (
    id: string,
    codec: JpegCodec,
    packets: Uint8Array[],
  ) => Promise<Uint8Array[]>;
  cancel: (id: string) => Promise<void>;
};
