// SPDX-FileCopyrightText: Copyright (C) 2023-2027 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import {
  buildRoadArrowTriangles,
  createAdDemoSceneUpdates,
  parseFillPattern,
  parseLineStyle,
  parseRoadArrowType,
  triangulatePolygon,
} from "./adPrimitives";
import type { RoadArrowType } from "./types";

describe("adPrimitives", () => {
  it("parses all 9 lane line styles including left-solid-right-dashed combinations", () => {
    expect(parseLineStyle([])).toBe(0);
    expect(parseLineStyle([{ key: "line_style", value: "solid" }])).toBe(0);
    expect(parseLineStyle([{ key: "line_style", value: "dashed" }])).toBe(1);
    expect(parseLineStyle([{ key: "lane_style", value: "double_solid" }])).toBe(2);
    expect(parseLineStyle([{ key: "lane_type", value: "double_dashed" }])).toBe(3);
    expect(parseLineStyle([{ key: "line_style", value: "left_solid_right_dashed" }])).toBe(4);
    expect(parseLineStyle([{ key: "line_style", value: "solid-dashed" }])).toBe(4);
    expect(parseLineStyle([{ key: "line_style", value: "left_dashed_right_solid" }])).toBe(5);
    expect(parseLineStyle([{ key: "line_style", value: "dashed_solid" }])).toBe(5);
    expect(parseLineStyle([{ key: "marking_type", value: "short_dashed" }])).toBe(6);
    expect(parseLineStyle([{ key: "line_style", value: "curb" }])).toBe(7);
    expect(parseLineStyle([{ key: "line_style", value: "fishbone" }])).toBe(8);
  });

  it("parses polygon fill patterns and road arrow types", () => {
    expect(parseFillPattern([])).toBeUndefined();
    expect(parseFillPattern([{ key: "marking_type", value: "drivable_area" }])).toBe(0);
    expect(parseFillPattern([{ key: "marking_type", value: "crosswalk" }])).toBe(1);
    expect(parseFillPattern([{ key: "fill_pattern", value: "diversion" }])).toBe(2);
    expect(parseFillPattern([{ key: "marking_type", value: "no_parking" }])).toBe(3);

    expect(parseRoadArrowType([])).toBeUndefined();
    expect(parseRoadArrowType([{ key: "arrow_type", value: "straight" }])).toBe("straight");
    expect(parseRoadArrowType([{ key: "arrow_type", value: "straight_left" }])).toBe(
      "straight_left",
    );
    expect(parseRoadArrowType([{ key: "direction", value: "u_turn" }])).toBe("u_turn");
  });

  it("triangulates convex and concave polygons into valid triangle vertices with metric UVs", () => {
    // Simple rectangle (4 verts -> 2 triangles = 6 vertices)
    const rect = triangulatePolygon([
      { x: 0, y: 0, z: 0 },
      { x: 4, y: 0, z: 0 },
      { x: 4, y: 2, z: 0 },
      { x: 0, y: 2, z: 0 },
    ]);
    expect(rect).toHaveLength(6);
    const maxU = Math.max(...rect.map((v) => v.u));
    const maxV = Math.max(...rect.map((v) => v.v));
    expect(maxU).toBeCloseTo(4);
    expect(maxV).toBeCloseTo(2);

    // Concave L-shape (6 verts -> 4 triangles = 12 vertices)
    const concave = triangulatePolygon([
      { x: 0, y: 0, z: 0 },
      { x: 4, y: 0, z: 0 },
      { x: 4, y: 1, z: 0 },
      { x: 1, y: 1, z: 0 },
      { x: 1, y: 4, z: 0 },
      { x: 0, y: 4, z: 0 },
    ]);
    expect(concave).toHaveLength(12);
  });

  it("generates triangle geometry for all 7 road-surface guidance arrow types", () => {
    const types: readonly RoadArrowType[] = [
      "straight",
      "left",
      "right",
      "straight_left",
      "straight_right",
      "u_turn",
      "left_right",
    ];
    for (const type of types) {
      const verts = buildRoadArrowTriangles(type, 4.0, 1.6);
      expect(verts.length).toBeGreaterThanOrEqual(9);
      expect(verts.length % 3).toBe(0);
    }
  });

  it("creates a non-empty AD demo scene showcase covering all primitive categories", () => {
    const updates = createAdDemoSceneUpdates();
    expect(updates.length).toBeGreaterThanOrEqual(4);
    const totalEntities = updates.reduce((sum, u) => sum + (u.message.entities?.length ?? 0), 0);
    expect(totalEntities).toBeGreaterThanOrEqual(20);
  });
});
