// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

/**
 * Unindexed 1x1x1 unit cube centered at the origin with outward face normals,
 * suitable for deck.gl SimpleMeshLayer `MeshArrays` input.
 */
export const UNIT_CUBE_MESH: { positions: Float32Array; normals: Float32Array } = (() => {
  // 6 faces * 2 triangles * 3 vertices = 36 vertices
  const p = 0.5;
  const n = -0.5;

  // prettier-ignore
  const positions = new Float32Array([
    // +Z (top)
    n,
    n,
    p,
    p,
    n,
    p,
    p,
    p,
    p,
    n,
    n,
    p,
    p,
    p,
    p,
    n,
    p,
    p,
    // -Z (bottom)
    n,
    p,
    n,
    p,
    p,
    n,
    p,
    n,
    n,
    n,
    p,
    n,
    p,
    n,
    n,
    n,
    n,
    n,
    // +X (front)
    p,
    n,
    n,
    p,
    p,
    n,
    p,
    p,
    p,
    p,
    n,
    n,
    p,
    p,
    p,
    p,
    n,
    p,
    // -X (back)
    n,
    p,
    n,
    n,
    n,
    n,
    n,
    n,
    p,
    n,
    p,
    n,
    n,
    n,
    p,
    n,
    p,
    p,
    // +Y (left)
    p,
    p,
    n,
    n,
    p,
    n,
    n,
    p,
    p,
    p,
    p,
    n,
    n,
    p,
    p,
    p,
    p,
    p,
    // -Y (right)
    n,
    n,
    n,
    p,
    n,
    n,
    p,
    n,
    p,
    n,
    n,
    n,
    p,
    n,
    p,
    n,
    n,
    p,
  ]);

  // prettier-ignore
  const normals = new Float32Array([
    // +Z
    0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
    // -Z
    0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
    // +X
    1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
    // -X
    -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
    // +Y
    0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
    // -Y
    0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0,
  ]);

  return { positions, normals };
})();

/**
 * 8 local unit cube corners in [-0.5, +0.5]^3.
 */
export const UNIT_CUBE_CORNERS: ReadonlyArray<readonly [number, number, number]> = [
  [-0.5, -0.5, -0.5], // 0
  [0.5, -0.5, -0.5], // 1
  [0.5, 0.5, -0.5], // 2
  [-0.5, 0.5, -0.5], // 3
  [-0.5, -0.5, 0.5], // 4
  [0.5, -0.5, 0.5], // 5
  [0.5, 0.5, 0.5], // 6
  [-0.5, 0.5, 0.5], // 7
];

/**
 * 12 edges of a unit cube as pairs of indices into UNIT_CUBE_CORNERS.
 */
export const UNIT_CUBE_EDGES: ReadonlyArray<readonly [number, number]> = [
  // bottom face
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 0],
  // top face
  [4, 5],
  [5, 6],
  [6, 7],
  [7, 4],
  // vertical edges
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
];
