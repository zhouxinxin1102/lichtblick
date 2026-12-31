// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { unpack } from "./nativePacket";

function packet(value: unknown): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(value));
  const result = new Uint8Array(json.length + 7);
  new DataView(result.buffer).setUint32(0, json.length, true);
  result.set(json, 4);
  result.set([1, 2, 3], 4 + json.length);
  return result;
}

describe("native batch metadata", () => {
  it("restores nested wire types without losing 64-bit precision", () => {
    const input = {
      fields: [null, 1, { $int: "42" }, { $int: "18446744073709551615" }],
      tags: {
        $map: [
          ["first", { $bytes: [0, 2] }],
          ["second", [{ $float: "-inf" }, { $int: "-1" }]],
        ],
      },
      other: { $bytes: [2, 1] },
    };
    expect(unpack(packet(input))).toEqual({
      fields: [null, 1, 42n, 18446744073709551615n],
      tags: { first: new Uint8Array([1, 2]), second: [-Infinity, -1n] },
      other: new Uint8Array([3]),
    });
  });
  it("rejects invalid binary ranges and forwards native errors", () => {
    expect(() => unpack(packet({ data: { $bytes: [2, 2] } }))).toThrow("Invalid native byte range");
    expect(() => unpack(packet({ error: "bad record" }))).toThrow("bad record");
  });
});
