// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

export type PickPass = "exact" | "nearby";
const LINE_TOLERANCE_CSS_PX = 6;

// The image camera scale is in CSS pixels. Picker uses the full drawing buffer.
export function imageLinePickWidth(widthCss: number, pixelRatio: number, pass: PickPass): number {
  return (
    (widthCss + (pass === "nearby" && widthCss > 0 ? 2 * LINE_TOLERANCE_CSS_PX : 0)) * pixelRatio
  );
}

// Exhaust exact hits before considering nearby lines. Each hit is hidden by the
// caller, so subsequent passes retain draw order without returning duplicates.
export function pickImageCandidates<T>(
  pick: (pass: PickPass) => T | undefined,
  hide: (hit: T) => void,
  limit: number,
  mode: "image" | "3d",
): T[] {
  const hits: T[] = [];
  const passes: PickPass[] = mode === "image" ? ["exact", "nearby"] : ["exact"];
  for (const pass of passes) {
    while (hits.length < limit) {
      const hit = pick(pass);
      if (hit == undefined) {
        break;
      }
      hits.push(hit);
      if (hits.length < limit) {
        hide(hit);
      }
    }
  }
  return hits;
}
