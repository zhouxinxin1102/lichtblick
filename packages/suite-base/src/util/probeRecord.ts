// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

/** Cyber Record has no magic bytes: verify its section layout and protobuf Header. */
export const RECORD_PROBE_BYTES = 16 + 2048 + 16;

export function isRecordHeader(bytes: Uint8Array, fileSize: number): boolean {
  if (bytes.length < RECORD_PROBE_BYTES || fileSize < RECORD_PROBE_BYTES) {
    return false;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerSize = view.getBigUint64(8, true);
  if (view.getUint32(0, true) !== 0 || headerSize === 0n || headerSize > 2048n) {
    return false;
  }
  // The next section starts after the fixed padded header, not after its protobuf payload.
  const next = 16 + 2048;
  const nextType = view.getUint32(next, true);
  const nextSize = view.getBigUint64(next + 8, true);
  if (
    ![1, 3, 4].includes(nextType) ||
    nextSize === 0n ||
    nextSize > BigInt(fileSize - RECORD_PROBE_BYTES)
  ) {
    return false;
  }
  const end = 16 + Number(headerSize);
  let pos = 16;
  const readVarint = (): bigint => {
    let result = 0n;
    for (let i = 0; i < 10 && pos < end; i++) {
      const byte = bytes[pos++]!;
      if (i === 9 && byte > 1) {
        break;
      }
      result |= BigInt(byte & 0x7f) << BigInt(i * 7);
      if ((byte & 0x80) === 0) {
        return result;
      }
    }
    throw new Error("Invalid protobuf varint");
  };
  let major: bigint | undefined;
  let metadata = false;
  try {
    while (pos < end) {
      const tag = readVarint();
      const field = tag >> 3n;
      if (field === 0n || field >= 1n << 29n) {
        return false;
      }
      switch (Number(tag & 7n)) {
        case 0: {
          const value = readVarint();
          if (field === 1n) {
            major = value;
          } else if (field >= 3n && field <= 15n) {
            metadata = true;
          }
          break;
        }
        case 1:
          pos += 8;
          break;
        case 2: {
          const length = readVarint();
          if (length > BigInt(end - pos)) {
            return false;
          }
          pos += Number(length);
          break;
        }
        case 5:
          pos += 4;
          break;
        default:
          return false;
      }
      if (pos > end) {
        return false;
      }
    }
    return major === 1n && metadata;
  } catch {
    return false;
  }
}
