// SPDX-FileCopyrightText: Copyright (C) 2023-2027 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import type { RawSceneUpdateMessage } from "./liveSceneAdapter";
import type { FillPattern, LineStyle, RoadArrowType } from "./types";

export interface Point3 {
  x: number;
  y: number;
  z: number;
}

export interface TriangleVertexUV {
  x: number;
  y: number;
  z: number;
  u: number;
  v: number;
}

type MetadataEntry = { readonly key: string; readonly value: string };

function getMetaValue(
  metadata: ReadonlyArray<MetadataEntry>,
  keys: readonly string[],
): string | undefined {
  for (const item of metadata) {
    const k = item.key.trim().toLowerCase();
    if (keys.includes(k)) {
      return item.value.trim().toLowerCase();
    }
  }
  return undefined;
}

const LINE_STYLE_ALIASES: Record<string, LineStyle> = {
  "0": 0,
  solid: 0,
  single_solid: 0,
  "1": 1,
  dashed: 1,
  single_dashed: 1,
  "2": 2,
  double_solid: 2,
  double: 2,
  "3": 3,
  double_dashed: 3,
  "4": 4,
  left_solid_right_dashed: 4,
  solid_dashed: 4,
  "solid-dashed": 4,
  "5": 5,
  left_dashed_right_solid: 5,
  dashed_solid: 5,
  "dashed-solid": 5,
  "6": 6,
  short_dashed: 6,
  guide: 6,
  guide_line: 6,
  "7": 7,
  curb: 7,
  kerb: 7,
  road_edge: 7,
  "8": 8,
  fishbone: 8,
  speed_reduction: 8,
};

export function parseLineStyle(metadata: ReadonlyArray<MetadataEntry>): LineStyle {
  const val = getMetaValue(metadata, ["line_style", "lane_style", "lane_type", "marking_type"]);
  if (val == undefined) {
    return 0;
  }
  return LINE_STYLE_ALIASES[val] ?? 0;
}

const FILL_PATTERN_ALIASES: Record<string, FillPattern> = {
  "0": 0,
  solid: 0,
  polygon: 0,
  drivable_area: 0,
  free_space: 0,
  parking_slot: 0,
  stop_line: 0,
  "1": 1,
  crosswalk: 1,
  zebra: 1,
  zebra_crossing: 1,
  "2": 2,
  hatch: 2,
  diversion: 2,
  diversion_zone: 2,
  gore: 2,
  no_entry: 2,
  "3": 3,
  grid: 3,
  no_parking: 3,
  yellow_grid: 3,
};

export function parseFillPattern(metadata: ReadonlyArray<MetadataEntry>): FillPattern | undefined {
  const val = getMetaValue(metadata, [
    "fill_pattern",
    "polygon_fill",
    "marking_type",
    "primitive_type",
    "type",
  ]);
  if (val == undefined) {
    return undefined;
  }
  return FILL_PATTERN_ALIASES[val];
}

const ROAD_ARROW_ALIASES: Record<string, RoadArrowType> = {
  straight: "straight",
  forward: "straight",
  left: "left",
  turn_left: "left",
  right: "right",
  turn_right: "right",
  straight_left: "straight_left",
  forward_left: "straight_left",
  straight_right: "straight_right",
  forward_right: "straight_right",
  u_turn: "u_turn",
  uturn: "u_turn",
  left_right: "left_right",
};

export function parseRoadArrowType(
  metadata: ReadonlyArray<MetadataEntry>,
): RoadArrowType | undefined {
  const val = getMetaValue(metadata, [
    "arrow_type",
    "road_arrow",
    "marking_type",
    "turn_type",
    "direction",
  ]);
  if (val == undefined) {
    return undefined;
  }
  return ROAD_ARROW_ALIASES[val];
}

function signedArea2D(pts: ReadonlyArray<Point3>): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

function pointInTriangle2D(p: Point3, a: Point3, b: Point3, c: Point3): boolean {
  const d1 = (p.x - b.x) * (a.y - b.y) - (a.x - b.x) * (p.y - b.y);
  const d2 = (p.x - c.x) * (b.y - c.y) - (b.x - c.x) * (p.y - c.y);
  const d3 = (p.x - a.x) * (c.y - a.y) - (c.x - a.x) * (p.y - a.y);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

/**
 * Triangulates a simple polygon (convex or concave) in the XY plane via ear clipping
 * and computes local metric UVs aligned to its first edge so crosswalk zebra stripes
 * and diversion hatching orient naturally along the marking.
 */
export function triangulatePolygon(rawPoints: ReadonlyArray<Point3>): TriangleVertexUV[] {
  // Drop duplicated closing vertex if present
  const pts: Point3[] = [];
  for (const pt of rawPoints) {
    const prev = pts[pts.length - 1];
    if (prev == undefined || Math.hypot(pt.x - prev.x, pt.y - prev.y, pt.z - prev.z) > 1e-5) {
      pts.push(pt);
    }
  }
  if (pts.length >= 2) {
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    if (Math.hypot(first.x - last.x, first.y - last.y, first.z - last.z) <= 1e-5) {
      pts.pop();
    }
  }
  if (pts.length < 3) {
    return [];
  }

  // Ensure CCW winding for ear clipping
  const ordered = signedArea2D(pts) < 0 ? [...pts].reverse() : [...pts];

  // UV basis aligned to edge 0 -> 1
  const origin = ordered[0]!;
  const p1 = ordered[1]!;
  const edgeLen = Math.hypot(p1.x - origin.x, p1.y - origin.y);
  const ux = edgeLen > 1e-5 ? (p1.x - origin.x) / edgeLen : 1;
  const uy = edgeLen > 1e-5 ? (p1.y - origin.y) / edgeLen : 0;
  const vx = -uy;
  const vy = ux;

  const toVertex = (p: Point3): TriangleVertexUV => {
    const dx = p.x - origin.x;
    const dy = p.y - origin.y;
    return {
      x: p.x,
      y: p.y,
      z: p.z,
      u: dx * ux + dy * uy,
      v: dx * vx + dy * vy,
    };
  };

  const indices = ordered.map((_, idx) => idx);
  const out: TriangleVertexUV[] = [];
  let guard = indices.length * indices.length;

  while (indices.length > 3 && guard > 0) {
    guard -= 1;
    let clipped = false;
    for (let i = 0; i < indices.length; i++) {
      const iPrev = indices[(i + indices.length - 1) % indices.length]!;
      const iCurr = indices[i]!;
      const iNext = indices[(i + 1) % indices.length]!;
      const a = ordered[iPrev]!;
      const b = ordered[iCurr]!;
      const c = ordered[iNext]!;

      // Convex corner check (CCW cross product > 0)
      const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      if (cross <= 1e-8) {
        continue;
      }

      let containsOther = false;
      for (const idx of indices) {
        if (idx === iPrev || idx === iCurr || idx === iNext) {
          continue;
        }
        if (pointInTriangle2D(ordered[idx]!, a, b, c)) {
          containsOther = true;
          break;
        }
      }
      if (containsOther) {
        continue;
      }

      out.push(toVertex(a), toVertex(b), toVertex(c));
      indices.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) {
      // Fallback fan triangulation for degenerate/self-intersecting polygons
      for (let i = 1; i + 1 < indices.length; i++) {
        out.push(
          toVertex(ordered[indices[0]!]!),
          toVertex(ordered[indices[i]!]!),
          toVertex(ordered[indices[i + 1]!]!),
        );
      }
      return out;
    }
  }

  if (indices.length === 3) {
    out.push(
      toVertex(ordered[indices[0]!]!),
      toVertex(ordered[indices[1]!]!),
      toVertex(ordered[indices[2]!]!),
    );
  }
  return out;
}

function pushQuad(
  out: TriangleVertexUV[],
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  halfW: number,
): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (len < 1e-5) {
    return;
  }
  const nx = (-dy / len) * halfW;
  const ny = (dx / len) * halfW;
  const a: TriangleVertexUV = { x: x0 - nx, y: y0 - ny, z: 0, u: 0, v: 0 };
  const b: TriangleVertexUV = { x: x0 + nx, y: y0 + ny, z: 0, u: 0, v: 1 };
  const c: TriangleVertexUV = { x: x1 + nx, y: y1 + ny, z: 0, u: 1, v: 1 };
  const d: TriangleVertexUV = { x: x1 - nx, y: y1 - ny, z: 0, u: 1, v: 0 };
  out.push(a, b, c, a, c, d);
}

function pushArrowHead(
  out: TriangleVertexUV[],
  baseX: number,
  baseY: number,
  dirX: number,
  dirY: number,
  headLen: number,
  headHalfW: number,
): void {
  const len = Math.hypot(dirX, dirY);
  if (len < 1e-5) {
    return;
  }
  const fx = dirX / len;
  const fy = dirY / len;
  const lx = -fy;
  const ly = fx;
  out.push(
    { x: baseX + lx * headHalfW, y: baseY + ly * headHalfW, z: 0, u: 0, v: 0 },
    { x: baseX - lx * headHalfW, y: baseY - ly * headHalfW, z: 0, u: 0, v: 1 },
    { x: baseX + fx * headLen, y: baseY + fy * headLen, z: 0, u: 1, v: 0.5 },
  );
}

/**
 * Generates crisp flat road-surface guidance arrow triangles in local XY space (+X forward).
 */
export function buildRoadArrowTriangles(
  type: RoadArrowType,
  length = 4.5,
  width = 1.8,
): TriangleVertexUV[] {
  const out: TriangleVertexUV[] = [];
  const halfL = length * 0.5;
  const shaftHalfW = Math.max(0.12, width * 0.12);
  const headLen = length * 0.34;
  const headHalfW = width * 0.32;

  const addStraight = () => {
    pushQuad(out, -halfL, 0, halfL - headLen, 0, shaftHalfW);
    pushArrowHead(out, halfL - headLen, 0, 1, 0, headLen, headHalfW);
  };

  const addLeftBranch = (startX: number) => {
    const turnX = startX + length * 0.22;
    const tipY = width * 0.55;
    pushQuad(out, -halfL, 0, turnX, 0, shaftHalfW);
    pushQuad(out, turnX, 0, turnX, tipY, shaftHalfW);
    pushArrowHead(out, turnX, tipY, 0, 1, headLen * 0.72, headHalfW * 0.85);
  };

  const addRightBranch = (startX: number) => {
    const turnX = startX + length * 0.22;
    const tipY = -width * 0.55;
    pushQuad(out, -halfL, 0, turnX, 0, shaftHalfW);
    pushQuad(out, turnX, 0, turnX, tipY, shaftHalfW);
    pushArrowHead(out, turnX, tipY, 0, -1, headLen * 0.72, headHalfW * 0.85);
  };

  switch (type) {
    case "straight":
      addStraight();
      break;
    case "left":
      addLeftBranch(0);
      break;
    case "right":
      addRightBranch(0);
      break;
    case "straight_left":
      addStraight();
      addLeftBranch(-length * 0.12);
      break;
    case "straight_right":
      addStraight();
      addRightBranch(-length * 0.12);
      break;
    case "left_right":
      addLeftBranch(0);
      addRightBranch(0);
      break;
    case "u_turn": {
      const topX = halfL * 0.55;
      const offsetY = width * 0.42;
      pushQuad(out, -halfL, -offsetY * 0.4, topX, -offsetY * 0.4, shaftHalfW);
      pushQuad(out, topX, -offsetY * 0.4, topX, offsetY, shaftHalfW);
      pushQuad(out, topX, offsetY, -halfL * 0.35, offsetY, shaftHalfW);
      pushArrowHead(out, -halfL * 0.35, offsetY, -1, 0, headLen * 0.75, headHalfW * 0.85);
      break;
    }
  }

  return out;
}

/**
 * Builds a comprehensive autonomous-driving demo SceneUpdate showcasing all supported
 * Buffer 3D primitives: 9 lane-line combinations, crosswalk, hatched diversion zone,
 * no-parking grid, drivable polygon, 7 road-surface arrows, traffic cones (tapered cylinders),
 * spheres (waypoints), outlined 3D bounding boxes, and 3D velocity arrows.
 */
export function createAdDemoSceneUpdates(): {
  topic: string;
  message: RawSceneUpdateMessage;
}[] {
  const laneSpecs: readonly {
    id: string;
    y: number;
    style: string;
    thickness: number;
    color: { r: number; g: number; b: number; a: number };
  }[] = [
    {
      id: "lane-curb-left",
      y: 12,
      style: "curb",
      thickness: 0.32,
      color: { r: 0.95, g: 0.82, b: 0.2, a: 1 },
    },
    {
      id: "lane-double-solid",
      y: 8,
      style: "double_solid",
      thickness: 0.34,
      color: { r: 1.0, g: 0.78, b: 0.12, a: 1 },
    },
    {
      id: "lane-left-solid-right-dashed",
      y: 4,
      style: "left_solid_right_dashed",
      thickness: 0.34,
      color: { r: 1.0, g: 0.82, b: 0.15, a: 1 },
    },
    {
      id: "lane-dashed",
      y: 0,
      style: "dashed",
      thickness: 0.18,
      color: { r: 0.95, g: 0.97, b: 1.0, a: 1 },
    },
    {
      id: "lane-left-dashed-right-solid",
      y: -4,
      style: "left_dashed_right_solid",
      thickness: 0.34,
      color: { r: 1.0, g: 0.82, b: 0.15, a: 1 },
    },
    {
      id: "lane-double-dashed",
      y: -8,
      style: "double_dashed",
      thickness: 0.34,
      color: { r: 0.95, g: 0.97, b: 1.0, a: 1 },
    },
    {
      id: "lane-fishbone",
      y: -12,
      style: "fishbone",
      thickness: 0.42,
      color: { r: 0.95, g: 0.97, b: 1.0, a: 1 },
    },
    {
      id: "lane-short-dashed",
      y: -16,
      style: "short_dashed",
      thickness: 0.18,
      color: { r: 0.5, g: 0.88, b: 1.0, a: 0.95 },
    },
  ];

  const laneEntities = laneSpecs.map((spec) => ({
    id: spec.id,
    frame_id: "base_link",
    metadata: [{ key: "line_style", value: spec.style }],
    lines: [
      {
        type: 0,
        thickness: spec.thickness,
        color: spec.color,
        points: [
          { x: -24, y: spec.y, z: 0.03 },
          { x: 0, y: spec.y, z: 0.03 },
          { x: 28, y: spec.y, z: 0.03 },
        ],
      },
    ],
  }));

  const roadArrowTypes: readonly RoadArrowType[] = [
    "straight",
    "left",
    "right",
    "straight_left",
    "straight_right",
    "u_turn",
    "left_right",
  ];

  const markingEntities = [
    // Zebra crosswalk
    {
      id: "crosswalk-1",
      frame_id: "base_link",
      metadata: [{ key: "marking_type", value: "crosswalk" }],
      lines: [
        {
          type: 1,
          color: { r: 0.96, g: 0.97, b: 1.0, a: 0.95 },
          points: [
            { x: 14, y: -11, z: 0.02 },
            { x: 14, y: 11, z: 0.02 },
            { x: 19, y: 11, z: 0.02 },
            { x: 19, y: -11, z: 0.02 },
          ],
        },
      ],
    },
    // Hatched diversion zone (concave / gore polygon)
    {
      id: "diversion-zone-1",
      frame_id: "base_link",
      metadata: [{ key: "marking_type", value: "diversion" }],
      lines: [
        {
          type: 1,
          color: { r: 1.0, g: 0.85, b: 0.25, a: 0.9 },
          points: [
            { x: -22, y: -14, z: 0.02 },
            { x: -12, y: -14, z: 0.02 },
            { x: -14, y: -10, z: 0.02 },
            { x: -22, y: -11, z: 0.02 },
          ],
        },
      ],
    },
    // Yellow no-parking grid
    {
      id: "no-parking-grid-1",
      frame_id: "base_link",
      metadata: [{ key: "marking_type", value: "no_parking" }],
      lines: [
        {
          type: 1,
          color: { r: 1.0, g: 0.78, b: 0.1, a: 0.85 },
          points: [
            { x: 21, y: -6, z: 0.02 },
            { x: 27, y: -6, z: 0.02 },
            { x: 27, y: 6, z: 0.02 },
            { x: 21, y: 6, z: 0.02 },
          ],
        },
      ],
    },
    // Semi-transparent drivable area polygon
    {
      id: "drivable-area-1",
      frame_id: "base_link",
      metadata: [{ key: "marking_type", value: "drivable_area" }],
      lines: [
        {
          type: 1,
          color: { r: 0.16, g: 0.72, b: 0.52, a: 0.28 },
          points: [
            { x: -20, y: -3.6, z: 0.01 },
            { x: 13, y: -3.6, z: 0.01 },
            { x: 13, y: 3.6, z: 0.01 },
            { x: -20, y: 3.6, z: 0.01 },
          ],
        },
      ],
    },
    // 7 road-surface guidance arrows
    ...roadArrowTypes.map((arrowType, idx) => ({
      id: `road-arrow-${arrowType}`,
      frame_id: "base_link",
      metadata: [{ key: "arrow_type", value: arrowType }],
      arrows: [
        {
          pose: {
            position: { x: -16 + idx * 4.6, y: 2.0, z: 0.04 },
            orientation: { x: 0, y: 0, z: 0, w: 1 },
          },
          shaft_length: 3.4,
          head_length: 1.0,
          head_diameter: 1.7,
          color: { r: 0.96, g: 0.98, b: 1.0, a: 0.92 },
        },
      ],
    })),
  ];

  // Traffic cones (tapered cylinders), waypoints (spheres), vehicles (boxes + 3D velocity arrows)
  const coneEntities = Array.from({ length: 8 }, (_, idx) => ({
    id: `cone-${idx}`,
    frame_id: "base_link",
    metadata: [{ key: "class", value: "traffic_cone" }],
    cylinders: [
      {
        pose: {
          position: { x: -10 + idx * 3.0, y: 10.2, z: 0.35 },
          orientation: { x: 0, y: 0, z: 0, w: 1 },
        },
        size: { x: 0.42, y: 0.42, z: 0.7 },
        bottom_scale: 1.0,
        top_scale: 0.14,
        color: { r: 1.0, g: 0.42, b: 0.1, a: 0.98 },
      },
    ],
  }));

  const waypointEntities = Array.from({ length: 10 }, (_, idx) => ({
    id: `waypoint-${idx}`,
    frame_id: "base_link",
    metadata: [{ key: "class", value: "waypoint" }],
    spheres: [
      {
        pose: {
          position: { x: -14 + idx * 3.0, y: -2.0 + Math.sin(idx * 0.45) * 1.2, z: 0.35 },
          orientation: { x: 0, y: 0, z: 0, w: 1 },
        },
        size: { x: 0.45, y: 0.45, z: 0.45 },
        color: { r: 0.25, g: 0.92, b: 1.0, a: 0.9 },
      },
    ],
  }));

  const vehicleEntities = [
    {
      id: "ego-car",
      frame_id: "base_link",
      metadata: [{ key: "class", value: "ego" }],
      cubes: [
        {
          pose: { position: { x: 0, y: -2, z: 0.8 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
          size: { x: 4.8, y: 2.0, z: 1.55 },
          color: { r: 0.18, g: 0.68, b: 1.0, a: 0.72 },
        },
      ],
      arrows: [
        {
          pose: { position: { x: 2.6, y: -2, z: 0.85 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
          shaft_length: 2.8,
          head_length: 0.8,
          head_diameter: 0.55,
          color: { r: 0.25, g: 1.0, b: 0.65, a: 0.95 },
        },
      ],
    },
    {
      id: "obstacle-truck",
      frame_id: "base_link",
      metadata: [{ key: "class", value: "truck" }],
      cubes: [
        {
          pose: {
            position: { x: 8, y: 6, z: 1.4 },
            orientation: { x: 0, y: 0, z: Math.sin(0.08), w: Math.cos(0.08) },
          },
          size: { x: 7.5, y: 2.5, z: 2.8 },
          color: { r: 0.98, g: 0.52, b: 0.22, a: 0.68 },
        },
      ],
    },
  ];

  return [
    { topic: "/demo/lane_lines", message: { entities: laneEntities } },
    { topic: "/demo/road_markings", message: { entities: markingEntities } },
    {
      topic: "/demo/cones_and_waypoints",
      message: { entities: [...coneEntities, ...waypointEntities] },
    },
    { topic: "/demo/vehicles", message: { entities: vehicleEntities } },
  ];
}
