// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import * as _ from "lodash-es";
import * as THREE from "three";

import { Renderable } from "./Renderable";

/** SceneEntity metadata keys use this prefix to opt into business ID search. */
const BUSINESS_ID_PREFIX = "business_id/";

type BusinessIds = ReadonlyMap<string, ReadonlySet<string>>;
type Metadata = readonly { key: string; value: string }[];

const idsByMetadata = new WeakMap<Metadata, BusinessIds>();

export function businessIds(metadata: Metadata): BusinessIds {
  const cached = idsByMetadata.get(metadata);
  if (cached) {
    return cached;
  }
  const ids = new Map<string, Set<string>>();
  for (const { key, value } of metadata) {
    if (
      typeof key !== "string" ||
      !key.startsWith(BUSINESS_ID_PREFIX) ||
      typeof value !== "string" ||
      value === ""
    ) {
      continue;
    }
    const field = key.slice(BUSINESS_ID_PREFIX.length);
    if (field !== "") {
      const values = ids.get(field) ?? new Set<string>();
      values.add(value);
      ids.set(field, values);
    }
  }
  idsByMetadata.set(metadata, ids);
  return ids;
}

export type SearchableEntity = {
  identity: number;
  entityId: string;
  topic: string;
  ids: BusinessIds;
  objects: readonly THREE.Object3D[];
};

type SearchHit = Pick<SearchableEntity, "identity" | "entityId" | "topic"> & {
  field: string;
  values: readonly string[];
};

type SearchSnapshot = {
  fields: readonly string[];
  matches: readonly SearchHit[];
  highlighted: readonly SearchHit[];
};

const EMPTY_SNAPSHOT: SearchSnapshot = {
  fields: [],
  matches: [],
  highlighted: [],
};

export class EntitySearch {
  public readonly scene = new THREE.Scene();
  #query: { field: string; values: ReadonlySet<string> } | undefined;
  #snapshot = EMPTY_SNAPSHOT;
  #highlighted = new Map<number, SearchHit>();
  #outlines = new Map<number, THREE.Box3Helper>();
  #listeners = new Set<() => void>();
  #emphasisOwner = new WeakMap<Renderable, number>();
  #emphasized = new Map<number, Set<Renderable>>();

  public constructor(private readonly redraw: () => void) {}

  public isActive(): boolean {
    return this.#query != undefined || this.#highlighted.size > 0;
  }

  public getSnapshot = (): SearchSnapshot => this.#snapshot;

  public subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  public setQuery(query: { field: string; values: string } | undefined): void {
    this.#query = query && {
      field: query.field,
      values: new Set(query.values.split(/\r?\n/).filter((value) => value !== "")),
    };
    this.redraw();
  }

  public toggle(hit: SearchHit): void {
    if (this.#highlighted.delete(hit.identity)) {
      this.#removeOutline(hit.identity);
    } else if (this.#snapshot.matches.includes(hit)) {
      this.#highlighted.set(hit.identity, hit);
    }
    this.redraw();
  }

  public clearHighlights(): void {
    this.#dropHighlights();
    this.#publish({ ...this.#snapshot, highlighted: [] });
    this.redraw();
  }

  public reset(): void {
    this.#dropHighlights();
    this.#publish(EMPTY_SNAPSHOT);
  }

  public update(entities: Iterable<SearchableEntity>): void {
    const fields = new Set<string>();
    const matches: SearchHit[] = [];
    const highlighted: SearchHit[] = [];
    const query = this.#query;
    for (const { identity, entityId, topic, ids, objects } of entities) {
      if (query) {
        for (const field of ids.keys()) {
          fields.add(field);
        }
        const values = [...(ids.get(query.field) ?? [])].filter((value) => query.values.has(value));
        if (values.length > 0) {
          matches.push({
            identity,
            entityId,
            topic,
            field: query.field,
            values,
          });
        }
      }

      const hit = this.#highlighted.get(identity);
      if (hit) {
        const currentIds = ids.get(hit.field);
        const values = hit.values.filter((value) => currentIds?.has(value) === true);
        if (values.length > 0) {
          const currentHit = { ...hit, values };
          this.#highlighted.set(identity, currentHit);
          highlighted.push(currentHit);
          this.#updateOutline(identity, objects);
        }
      }
    }

    const remaining = new Set(highlighted.map((hit) => hit.identity));
    for (const identity of this.#highlighted.keys()) {
      if (!remaining.has(identity)) {
        this.#highlighted.delete(identity);
        this.#removeOutline(identity);
      }
    }
    this.#publish({ fields: [...fields].sort(), matches, highlighted });
  }

  #publish(snapshot: SearchSnapshot): void {
    if (!_.isEqual(snapshot, this.#snapshot)) {
      this.#snapshot = snapshot;
      for (const listener of this.#listeners) {
        listener();
      }
    }
  }

  #dropHighlights(): void {
    this.#highlighted.clear();
    for (const identity of this.#outlines.keys()) {
      this.#removeOutline(identity);
    }
  }

  #removeOutline(identity: number): void {
    for (const object of this.#emphasized.get(identity) ?? []) {
      if (this.#emphasisOwner.get(object) === identity) {
        object.setSearchHighlighted({ highlighted: false });
        this.#emphasisOwner.delete(object);
      }
    }
    this.#emphasized.delete(identity);
    const outline = this.#outlines.get(identity);
    if (outline) {
      outline.removeFromParent();
      outline.dispose();
      this.#outlines.delete(identity);
    }
  }

  #updateOutline(identity: number, objects: readonly THREE.Object3D[]): void {
    const current = new Set(objects.filter((object): object is Renderable => object instanceof Renderable));
    for (const previous of this.#emphasized.get(identity) ?? []) {
      if (!current.has(previous)) {
        previous.setSearchHighlighted({ highlighted: false });
      }
    }
    for (const object of current) {
      this.#emphasisOwner.set(object, identity);
      object.setSearchHighlighted({ highlighted: true });
    }
    this.#emphasized.set(identity, current);
    let outline = this.#outlines.get(identity);
    if (!outline) {
      outline = new THREE.Box3Helper(new THREE.Box3(), new THREE.Color(0xffc247));
      const material = outline.material as THREE.LineBasicMaterial;
      material.depthTest = false;
      material.depthWrite = false;
      outline.frustumCulled = false;
      this.#outlines.set(identity, outline);
      this.scene.add(outline);
    }
    const bounds = outline.box.makeEmpty();
    const worldBox = new THREE.Box3();
    for (const object of objects) {
      object.updateWorldMatrix(true, true);
      object.traverseVisible((child) => {
        if (child instanceof THREE.InstancedMesh) {
          child.computeBoundingBox();
          if (child.boundingBox != undefined) {
            bounds.union(worldBox.copy(child.boundingBox).applyMatrix4(child.matrixWorld));
          }
        } else if (
          child instanceof THREE.Mesh ||
          child instanceof THREE.Line ||
          child instanceof THREE.Points
        ) {
          const geometry = child.geometry as THREE.BufferGeometry;
          // Instanced outline geometry duplicates a mesh, whose bounds are already included.
          if (geometry.hasAttribute("instanceMatrix")) {
            return;
          }
          // Streaming primitives may update positions in place without invalidating geometry bounds.
          geometry.computeBoundingBox();
          if (geometry.boundingBox != undefined) {
            bounds.union(worldBox.copy(geometry.boundingBox).applyMatrix4(child.matrixWorld));
          }
        }
      });
    }
    outline.visible = !bounds.isEmpty() && [...bounds.min, ...bounds.max].every(Number.isFinite);
    if (outline.visible) {
      bounds.expandByScalar(Math.max(bounds.getSize(new THREE.Vector3()).length() * 0.02, 0.01));
    }
  }
}
