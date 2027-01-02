// SPDX-FileCopyrightText: Copyright (C) 2023-2027 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { BUFFER_COPIES_PER_SLOT, SLOT_KEYS, SLOT_LAYOUTS } from "./constants";
import type { SlotKey } from "./types";

/**
 * Reusable fixed-capacity ArrayBuffer pool per dynamic geometry slot.
 */
export class BufferPool {
  readonly #available: Record<SlotKey, ArrayBuffer[]>;
  readonly #expectedByteLength: Record<SlotKey, number>;

  public constructor(copiesPerSlot: number = BUFFER_COPIES_PER_SLOT) {
    this.#available = {
      lines: [],
      boxes: [],
      arrows: [],
      triangles: [],
      spheres: [],
      cylinders: [],
    };
    this.#expectedByteLength = {
      lines: SLOT_LAYOUTS.lines.strideBytes * SLOT_LAYOUTS.lines.capacity,
      boxes: SLOT_LAYOUTS.boxes.strideBytes * SLOT_LAYOUTS.boxes.capacity,
      arrows: SLOT_LAYOUTS.arrows.strideBytes * SLOT_LAYOUTS.arrows.capacity,
      triangles: SLOT_LAYOUTS.triangles.strideBytes * SLOT_LAYOUTS.triangles.capacity,
      spheres: SLOT_LAYOUTS.spheres.strideBytes * SLOT_LAYOUTS.spheres.capacity,
      cylinders: SLOT_LAYOUTS.cylinders.strideBytes * SLOT_LAYOUTS.cylinders.capacity,
    };

    for (const key of SLOT_KEYS) {
      const byteLength = this.#expectedByteLength[key];
      for (let i = 0; i < copiesPerSlot; i++) {
        this.#available[key].push(new ArrayBuffer(byteLength));
      }
    }
  }

  public acquire(slotKey: SlotKey): ArrayBuffer | undefined {
    return this.#available[slotKey].pop();
  }

  public recycle(slotKey: SlotKey, buffer: ArrayBuffer): boolean {
    if (buffer.byteLength !== this.#expectedByteLength[slotKey]) {
      return false;
    }
    this.#available[slotKey].push(buffer);
    return true;
  }

  public availableCounts(): Record<SlotKey, number> {
    return {
      lines: this.#available.lines.length,
      boxes: this.#available.boxes.length,
      arrows: this.#available.arrows.length,
      triangles: this.#available.triangles.length,
      spheres: this.#available.spheres.length,
      cylinders: this.#available.cylinders.length,
    };
  }
}
