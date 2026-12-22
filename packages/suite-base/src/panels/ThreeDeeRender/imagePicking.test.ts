// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { PickPass, imageLinePickWidth, pickImageCandidates } from "./imagePicking";
import { RenderableLineAnnotation } from "./renderables/ImageMode/annotations/RenderableLineAnnotation";

describe("image line picking", () => {
  it.each([1, 1.25, 2])("preserves six CSS pixels per side at DPR %p", (ratio) => {
    for (const zoom of [0.125, 1, 4]) {
      const width = 2 * zoom;
      expect(imageLinePickWidth(width, ratio, "exact")).toBe(width * ratio);
      const radius = imageLinePickWidth(width, ratio, "nearby") / (2 * ratio);
      expect(radius).toBe(width / 2 + 6);
    }
    expect(imageLinePickWidth(0, ratio, "nearby")).toBe(0);
  });

  it("keeps overlapping exact hits ahead of nearby lines in draw order", () => {
    const visible = new Set(["near", "top", "bottom"]);
    const hits = pickImageCandidates(
      (pass) => [...visible].find((id) => pass === "nearby" || id !== "near"),
      (id) => visible.delete(id),
      10,
      "image",
    );
    expect(hits).toEqual(["top", "bottom", "near"]);
  });

  it("stops hover after one exact hit or one fallback pass", () => {
    const hide = jest.fn();
    const pick = jest.fn((pass: PickPass): string | undefined =>
      pass === "nearby" ? "near" : undefined,
    );
    expect(pickImageCandidates(pick, hide, 1, "image")).toEqual(["near"]);
    expect(pick.mock.calls).toEqual([["exact"], ["nearby"]]);
    pick.mockClear().mockReturnValue("exact");
    expect(pickImageCandidates(pick, hide, 1, "image")).toEqual(["exact"]);
    expect(pick).toHaveBeenCalledTimes(1);
    expect(hide).not.toHaveBeenCalled();
  });

  it("distinguishes overlapping annotations and detects reuse on a later frame", () => {
    const line = new RenderableLineAnnotation("/boxes");
    const circle = {
      type: "circle" as const,
      stamp: { sec: 1, nsec: 0 },
      radius: 5,
      thickness: 1,
      position: { x: 10, y: 10 },
      messagePath: ["circles", 0],
    };
    line.setAnnotationFromCircle(circle, undefined);
    const first = line.getAnnotationIdentity();
    expect(line.name).toBe("/boxes / circles / 0");
    line.setScale(2, 800, 600, 2);
    expect(line.getAnnotationIdentity()).toBe(first);
    line.setAnnotationFromCircle({ ...circle, messagePath: ["circles", 1] }, undefined);
    expect(line.name).toBe("/boxes / circles / 1");
    expect(line.getAnnotationIdentity()).not.toBe(first);
    expect(line.topic).toBe("/boxes");
    line.dispose();
  });
});
