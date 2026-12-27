// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { SceneEntity, SceneEntityDeletion, SceneEntityDeletionType } from "@foxglove/schemas";

import { toNanoSec } from "@lichtblick/rostime";
import { EntitySourceFrame } from "@lichtblick/suite-base/util/entitySources";

import { PrimitivePool } from "./primitives/PrimitivePool";
import { RenderableArrows } from "./primitives/RenderableArrows";
import { RenderableCubes } from "./primitives/RenderableCubes";
import { RenderableCylinders } from "./primitives/RenderableCylinders";
import { RenderableLines } from "./primitives/RenderableLines";
import { RenderableModels } from "./primitives/RenderableModels";
import { RenderableSpheres } from "./primitives/RenderableSpheres";
import { RenderableTexts } from "./primitives/RenderableTexts";
import { RenderableTriangles } from "./primitives/RenderableTriangles";
import { ALL_PRIMITIVE_TYPES, PrimitiveType } from "./primitives/constants";
import { missingTransformMessage, MISSING_TRANSFORM } from "./transforms";
import { businessIds, type SearchableEntity } from "../EntitySearch";
import type { IRenderer } from "../IRenderer";
import { BaseUserData, Renderable } from "../Renderable";
import { LayerSettingsEntity } from "../settings";
import { updatePose } from "../updatePose";

const INVALID_DELETION_TYPE = "INVALID_DELETION_TYPE";

export type EntityTopicUserData = BaseUserData & {
  topic: string;
  settings: LayerSettingsEntity;
};

let nextSearchIdentity = 0;

type EntityRenderables = {
  [PrimitiveType.CUBES]?: RenderableCubes;
  [PrimitiveType.MODELS]?: RenderableModels;
  [PrimitiveType.LINES]?: RenderableLines;
  [PrimitiveType.CYLINDERS]?: RenderableCylinders;
  [PrimitiveType.ARROWS]?: RenderableArrows;
  [PrimitiveType.SPHERES]?: RenderableSpheres;
  [PrimitiveType.TEXTS]?: RenderableTexts;
  [PrimitiveType.TRIANGLES]?: RenderableTriangles;
};

export const PRIMITIVE_KEYS = {
  [PrimitiveType.CUBES]: "cubes",
  [PrimitiveType.MODELS]: "models",
  [PrimitiveType.LINES]: "lines",
  [PrimitiveType.CYLINDERS]: "cylinders",
  [PrimitiveType.ARROWS]: "arrows",
  [PrimitiveType.SPHERES]: "spheres",
  [PrimitiveType.TEXTS]: "texts",
  [PrimitiveType.TRIANGLES]: "triangles",
} as const;

export class TopicEntities extends Renderable<EntityTopicUserData> {
  public override pickable = false;
  #hasSnapshot = false;
  #renderablesById = new Map<string, { identity: number; primitives: EntityRenderables }>();

  public constructor(
    name: string,
    private primitivePool: PrimitivePool,
    renderer: IRenderer,
    userData: EntityTopicUserData,
  ) {
    super(name, renderer, userData);
  }

  public override dispose(): void {
    this.#deleteAllEntities();
  }

  public updateSettings(): void {
    // Updates each individual primitive renderable using the current topic settings
    for (const { primitives: renderables } of this.#renderablesById.values()) {
      for (const renderable of Object.values(renderables)) {
        renderable.updateSettings(this.userData.settings);
      }
    }
  }

  public setColorScheme(colorScheme: "dark" | "light"): void {
    for (const { primitives: renderables } of this.#renderablesById.values()) {
      for (const renderable of Object.values(renderables)) {
        renderable.setColorScheme(colorScheme);
      }
    }
  }

  public startFrame(currentTime: bigint, renderFrameId: string, fixedFrameId: string): void {
    this.visible = this.userData.settings.visible;
    if (!this.visible) {
      this.renderer.settings.errors.clearTopic(this.topic);
      return;
    }

    for (const { primitives: renderables } of this.#renderablesById.values()) {
      for (const renderable of Object.values(renderables)) {
        const entity = renderable.userData.entity;
        if (!entity) {
          continue;
        }

        // Check if this entity has expired
        const expiresAt = renderable.userData.expiresAt;
        if (expiresAt != undefined && currentTime > expiresAt) {
          this.#deleteEntity(entity.id);
          break;
        }

        const frameId = this.renderer.normalizeFrameId(entity.frame_id);
        const srcTime = entity.frame_locked ? currentTime : toNanoSec(entity.timestamp);
        const updated = updatePose(
          renderable,
          this.renderer.transformTree,
          renderFrameId,
          fixedFrameId,
          frameId,
          currentTime,
          srcTime,
        );
        renderable.visible = updated;
        const topic = this.userData.topic;
        if (!updated) {
          const message = missingTransformMessage(renderFrameId, fixedFrameId, frameId);
          this.renderer.settings.errors.addToTopic(topic, MISSING_TRANSFORM, message);
        } else {
          this.renderer.settings.errors.removeFromTopic(topic, MISSING_TRANSFORM);
        }
      }
    }
  }

  public *searchableEntities(): IterableIterator<SearchableEntity> {
    if (!this.visible) {
      return;
    }
    for (const [entityId, { identity, primitives }] of this.#renderablesById) {
      const objects = Object.values(primitives).filter(
        (primitive) => primitive.visible && primitive.children.some((child) => child.visible),
      );
      const metadata = objects[0]?.userData.entity?.metadata;
      if (metadata) {
        const ids = businessIds(metadata);
        if (ids.size > 0) {
          yield {
            identity,
            entityId,
            topic: this.userData.topic,
            ids,
            objects,
          };
        }
      }
    }
  }

  public snapshotSelection(entityId: string): Renderable | "absent" | "waiting" | "unavailable" {
    if (!this.#hasSnapshot) {
      return "waiting";
    }
    const primitives = this.#renderablesById.get(entityId)?.primitives;
    if (!primitives) {
      return "absent";
    }
    // Use the same primitive order on every frame and only bind a drawable primitive.
    for (const type of ALL_PRIMITIVE_TYPES) {
      const renderable = primitives[type];
      if (renderable?.visible === true) {
        return renderable;
      }
    }
    return "unavailable";
  }

  public reconcileSnapshot(
    entities: ReadonlyMap<string, SceneEntity>,
    receiveTime: bigint,
    sourceFrame?: EntitySourceFrame,
  ): void {
    this.#hasSnapshot = true;
    for (const id of this.#renderablesById.keys()) {
      if (!entities.has(id)) {
        this.#deleteEntity(id);
      }
    }
    for (const entity of entities.values()) {
      this.addOrUpdateEntity(entity, receiveTime, sourceFrame);
    }
  }

  public addOrUpdateEntity(
    entity: SceneEntity,
    receiveTime: bigint,
    sourceFrame?: EntitySourceFrame,
  ): void {
    let entry = this.#renderablesById.get(entity.id);
    if (!entry) {
      entry = { identity: nextSearchIdentity++, primitives: {} };
      this.#renderablesById.set(entity.id, entry);
    }
    const renderables = entry.primitives;

    for (const primitiveType of ALL_PRIMITIVE_TYPES) {
      const hasPrimitives = entity[PRIMITIVE_KEYS[primitiveType]].length > 0;
      let renderable = renderables[primitiveType];
      if (hasPrimitives) {
        if (!renderable) {
          renderable = this.primitivePool.acquire(primitiveType);
          renderable.name = `${entity.id}:${primitiveType} on ${this.topic}`;
          renderable.userData.entityId = `${entity.id}:${primitiveType}`;
          renderable.userData.settingsPath = this.userData.settingsPath;
          renderable.setColorScheme(this.renderer.colorScheme);
          // @ts-expect-error TS doesn't know that renderable matches primitiveType
          renderables[primitiveType] = renderable;
          this.add(renderable);
        }
        renderable.update(this.userData.topic, entity, this.userData.settings, receiveTime);
        renderable.userData.sourceFrame = sourceFrame;
      } else if (renderable) {
        this.#detach(renderable);
        delete renderables[primitiveType];
        this.primitivePool.release(primitiveType, renderable);
      }
    }
  }

  public deleteEntities(deletion: SceneEntityDeletion): void {
    switch (deletion.type) {
      case SceneEntityDeletionType.MATCHING_ID:
        this.#deleteEntity(deletion.id);
        break;
      case SceneEntityDeletionType.ALL:
        this.#deleteAllEntities();
        break;
      default:
        // Unknown action
        this.renderer.settings.errors.addToTopic(
          this.topic,
          INVALID_DELETION_TYPE,
          `Invalid deletion type ${deletion.type}`,
        );
    }
  }

  #detach(primitive: NonNullable<EntityRenderables[PrimitiveType]>): void {
    this.renderer.invalidateRenderable(primitive);
    this.remove(primitive);
    primitive.userData.sourceFrame = undefined;
  }

  #removeRenderables(renderables: EntityRenderables): void {
    for (const [primitiveType, primitive] of Object.entries(renderables) as [
      PrimitiveType,
      EntityRenderables[PrimitiveType],
    ][]) {
      if (primitive) {
        this.#detach(primitive);
        this.primitivePool.release(primitiveType, primitive);
      }
    }
  }

  #deleteEntity(id: string) {
    const renderables = this.#renderablesById.get(id)?.primitives;
    if (renderables) {
      this.#removeRenderables(renderables);
    }
    this.#renderablesById.delete(id);
  }

  #deleteAllEntities() {
    for (const { primitives: renderables } of this.#renderablesById.values()) {
      this.#removeRenderables(renderables);
    }
    this.#renderablesById.clear();
  }
}
