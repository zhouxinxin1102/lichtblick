// SPDX-FileCopyrightText: Copyright (C) 2023-2027 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { BufferPool } from "./bufferPool";
import { SLOT_LAYOUTS } from "./constants";

describe("BufferPool", () => {
  it("preallocates dual buffers and enforces backpressure when exhausted", () => {
    const pool = new BufferPool(2);
    expect(pool.availableCounts().lines).toBe(2);

    const b1 = pool.acquire("lines");
    const b2 = pool.acquire("lines");
    const b3 = pool.acquire("lines");

    expect(b1?.byteLength).toBe(SLOT_LAYOUTS.lines.strideBytes * SLOT_LAYOUTS.lines.capacity);
    expect(b2?.byteLength).toBe(SLOT_LAYOUTS.lines.strideBytes * SLOT_LAYOUTS.lines.capacity);
    expect(b3).toBeUndefined();

    expect(pool.recycle("lines", b1!)).toBe(true);
    expect(pool.availableCounts().lines).toBe(1);
  });

  it("rejects mismatched buffer sizes on recycle", () => {
    const pool = new BufferPool(1);
    const wrong = new ArrayBuffer(16);
    expect(pool.recycle("boxes", wrong)).toBe(false);
    expect(pool.availableCounts().boxes).toBe(1);
  });
});
