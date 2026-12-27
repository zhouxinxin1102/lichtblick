// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import {
  ArrowPrimitive,
  CubePrimitive,
  CylinderPrimitive,
  LinePrimitive,
  LineType,
  ModelPrimitive,
  SceneEntity,
  SceneEntityDeletion,
  SceneEntityDeletionType,
  SceneUpdate,
  SpherePrimitive,
  TextPrimitive,
  TriangleListPrimitive,
} from "@foxglove/schemas";
import { SceneUpdate as sceneUpdateSchema } from "@foxglove/schemas/jsonschema";

import { toNanoSec } from "@lichtblick/rostime";
import { SettingsTreeAction } from "@lichtblick/suite";

import { PRIMITIVE_KEYS, TopicEntities } from "./TopicEntities";
import type { SearchableEntity } from "../EntitySearch";
import type { AnyRendererSubscription, IRenderer } from "../IRenderer";
import { SELECTED_ID_VARIABLE } from "../Renderable";
import { PartialMessage, PartialMessageEvent, SceneExtension } from "../SceneExtension";
import { SettingsTreeEntry, SettingsTreeNodeWithActionHandler } from "../SettingsManager";
import { SCENE_UPDATE_DATATYPES } from "../foxglove";
import {
  normalizeColorRGBA,
  normalizeColorRGBAs,
  normalizePose,
  normalizeTime,
  normalizeVector3,
  normalizeByteArray,
} from "../normalizeMessages";
import { LayerSettingsEntity } from "../settings";
import { topicIsConvertibleToSchema } from "../topicIsConvertibleToSchema";
import { makePose } from "../transforms";
import { PrimitivePool } from "./primitives/PrimitivePool";

const SCENE_ENTITIES_DEFAULT_SETTINGS: LayerSettingsEntity = {
  showOutlines: true,
  visible: false,
  color: undefined,
  selectedIdVariable: undefined,
};

export class FoxgloveSceneEntities extends SceneExtension<TopicEntities> {
  public static extensionId = "foxglove.SceneEntities";
  #primitivePool = new PrimitivePool(this.renderer);

  public constructor(renderer: IRenderer, name: string = FoxgloveSceneEntities.extensionId) {
    super(name, renderer);
    renderer.on("topicsChanged", this.#invalidateSnapshots);
    renderer.on("configChange", this.#invalidateSnapshots);
    this.#previousTopics = renderer.topicsByName;
  }

  #previousTopics: IRenderer["topicsByName"];

  #invalidateSnapshots = (): void => {
    const current = this.renderer.topicsByName;
    const previous = this.#previousTopics;
    this.#previousTopics = current;
    const invalid = (topic: string) => {
      const source = previous?.get(topic)?.snapshotSource;
      return (
        source !== current?.get(topic)?.snapshotSource ||
        (source != undefined && this.renderer.config.topics[topic]?.visible !== true)
      );
    };

    // A hidden output can still have messages waiting for the next animation frame.
    const subscriptions = this.renderer.schemaSubscriptions.get("foxglove.SceneUpdate");
    for (const subscription of subscriptions ?? []) {
      if (subscription.handler === this.#handleSceneUpdate && subscription.queue) {
        subscription.queue = subscription.queue.filter((event) => !invalid(event.topic));
      }
    }
    for (const [topic, renderable] of this.renderables) {
      if (invalid(topic)) {
        this.remove(renderable);
        renderable.dispose();
        this.renderables.delete(topic);
        this.renderer.settings.errors.clearTopic(topic);
      }
    }
  };

  public override dispose(): void {
    this.renderer.off("topicsChanged", this.#invalidateSnapshots);
    this.renderer.off("configChange", this.#invalidateSnapshots);
    super.dispose();
    this.#primitivePool.dispose();
  }

  public override getSubscriptions(): readonly AnyRendererSubscription[] {
    return [
      {
        type: "schema",
        schemaNames: SCENE_UPDATE_DATATYPES,
        subscription: { handler: this.#handleSceneUpdate },
      },
    ];
  }

  public override settingsNodes(): SettingsTreeEntry[] {
    const configTopics = this.renderer.config.topics;
    const entries: SettingsTreeEntry[] = [];
    for (const topic of this.renderer.topics ?? []) {
      if (!topicIsConvertibleToSchema(topic, SCENE_UPDATE_DATATYPES)) {
        continue;
      }
      const config = (configTopics[topic.name] ?? {}) as Partial<LayerSettingsEntity>;

      const node: SettingsTreeNodeWithActionHandler = {
        label: topic.name,
        icon: "Shapes",
        order: topic.name.toLocaleLowerCase(),
        fields: {
          color: { label: "Color", input: "rgba", value: config.color },
          showOutlines: {
            label: "Show outlines",
            input: "boolean",
            value: config.showOutlines ?? SCENE_ENTITIES_DEFAULT_SETTINGS.showOutlines,
          },
          selectedIdVariable: {
            label: "Selection Variable",
            input: "string",
            help: "When selecting a SceneEntity, this global variable will be set to the entity ID",
            value: config.selectedIdVariable,
            placeholder: SELECTED_ID_VARIABLE,
          },
        },
        visible: config.visible ?? SCENE_ENTITIES_DEFAULT_SETTINGS.visible,
        handler: this.handleSettingsAction,
      };

      entries.push({ path: ["topics", topic.name], node });
    }
    return entries;
  }

  public override startFrame(
    currentTime: bigint,
    renderFrameId: string,
    fixedFrameId: string,
  ): void {
    // Don't use SceneExtension#startFrame() because our renderables represent one topic each with
    // many entities. Instead, call startFrame on each renderable
    const canProjectScene = this.renderer.cameraHandler.canProjectScene?.() ?? true;
    for (const [topic, renderable] of this.renderables) {
      if (!canProjectScene && this.renderer.topicsByName?.get(topic)?.semanticLayer != undefined) {
        renderable.visible = false;
      } else {
        renderable.startFrame(currentTime, renderFrameId, fixedFrameId);
      }
    }
  }

  public *searchableEntities(): IterableIterator<SearchableEntity> {
    if (this.visible) {
      for (const renderable of this.renderables.values()) {
        yield* renderable.searchableEntities();
      }
    }
  }

  public override setColorScheme(
    colorScheme: "dark" | "light",
    _backgroundColor: THREE.Color | undefined,
  ): void {
    for (const renderable of this.renderables.values()) {
      renderable.setColorScheme(colorScheme);
    }
  }

  public override handleSettingsAction = (action: SettingsTreeAction): void => {
    const path = action.payload.path;
    if (action.action !== "update" || path.length !== 3) {
      return;
    }

    this.saveSetting(path, action.payload.value);

    this.#syncSettings(path[1]!);
  };

  public setLayerVisibility(names: readonly string[], { visible }: { visible: boolean }): void {
    this.renderer.updateConfig((draft) => {
      for (const name of names) {
        draft.topics[name] = { ...draft.topics[name], visible };
      }
    });
    for (const name of names) {
      this.#syncSettings(name);
    }
    this.updateSettingsTree();
  }

  #syncSettings(topicName: string): void {
    const renderable = this.renderables.get(topicName);
    if (renderable) {
      const settings = this.renderer.config.topics[topicName];
      renderable.userData.settings = { ...SCENE_ENTITIES_DEFAULT_SETTINGS, ...settings };
      renderable.updateSettings();
    }
  }

  #handleSceneUpdate = (messageEvent: PartialMessageEvent<SceneUpdate>): void => {
    const topic = messageEvent.topic;
    const sceneUpdates = messageEvent.message;
    if (messageEvent.sceneUpdateMode === "snapshot") {
      if (
        messageEvent.snapshotSource == undefined ||
        messageEvent.snapshotSource !== this.renderer.topicsByName?.get(topic)?.snapshotSource ||
        this.renderer.config.topics[topic]?.visible !== true
      ) {
        return;
      }
      let snapshot;
      try {
        snapshot = normalizeSnapshot(sceneUpdates);
      } catch (error) {
        if (this.renderer.topicsByName.get(topic)?.processorOrigin != undefined) {
          this.#getTopicEntities(topic).reconcileSnapshot(
            new Map(),
            toNanoSec(messageEvent.receiveTime),
          );
        }
        this.renderer.settings.errors.addToTopic(topic, "INVALID_SNAPSHOT", String(error));
        return;
      }
      for (const entity of snapshot.values()) {
        this.renderer.addCoordinateFrame(entity.frame_id);
      }
      this.renderer.settings.errors.removeFromTopic(topic, "INVALID_SNAPSHOT");
      this.#getTopicEntities(topic).reconcileSnapshot(
        snapshot,
        toNanoSec(messageEvent.receiveTime),
        {
          originalMessageEvent: messageEvent.originalMessageEvent,
          entitySources: messageEvent.entitySources,
        },
      );
      return;
    }

    for (const deletionMsg of sceneUpdates.deletions ?? []) {
      if (deletionMsg) {
        const deletion = normalizeSceneEntityDeletion(deletionMsg);
        this.#getTopicEntities(topic).deleteEntities(deletion);
      }
    }

    for (const entityMsg of sceneUpdates.entities ?? []) {
      if (entityMsg) {
        const entity = normalizeSceneEntity(entityMsg);
        this.#getTopicEntities(topic).addOrUpdateEntity(
          entity,
          toNanoSec(messageEvent.receiveTime),
        );
      }
    }
  };

  #getTopicEntities(topic: string): TopicEntities {
    let topicEntities = this.renderables.get(topic);
    if (!topicEntities) {
      const userSettings = this.renderer.config.topics[topic];

      topicEntities = new TopicEntities(topic, this.#primitivePool, this.renderer, {
        receiveTime: -1n,
        messageTime: -1n,
        frameId: "",
        pose: makePose(),
        settingsPath: ["topics", topic],
        topic,
        settings: { ...SCENE_ENTITIES_DEFAULT_SETTINGS, ...userSettings },
      });
      this.renderables.set(topic, topicEntities);
      this.add(topicEntities);
    }
    return topicEntities;
  }
}

const primitiveKeys = Object.values(PRIMITIVE_KEYS);

// These are the field shapes used by the existing SceneUpdate schema. Check the
// normalized values so omitted fields can still use the renderer's defaults.
type FieldShape = {
  type?: string;
  oneOf?: readonly { const: number }[];
  properties?: Record<string, FieldShape>;
  items?: FieldShape;
  contentEncoding?: string;
};

function validateField(value: unknown, shape: FieldShape, path: string): void {
  if (shape.oneOf?.some((option) => option.const === value) === true) {
    return;
  }
  if (shape.contentEncoding === "base64" && value instanceof Uint8Array) {
    return;
  }
  if (shape.items && Array.isArray(value)) {
    const itemShape = shape.items;
    value.forEach((item, index) => {
      validateField(item, itemShape, `${path}[${index}]`);
    });
    return;
  }
  if (
    shape.properties &&
    value != undefined &&
    typeof value === "object" &&
    !Array.isArray(value)
  ) {
    for (const [key, field] of Object.entries(shape.properties)) {
      validateField((value as Record<string, unknown>)[key], field, `${path}.${key}`);
    }
    return;
  }
  if (
    ((shape.type === "number" || shape.type === "integer") &&
      typeof value === "number" &&
      Number.isFinite(value) &&
      (shape.type !== "integer" || Number.isSafeInteger(value))) ||
    (shape.type === "boolean" && typeof value === "boolean") ||
    (shape.type === "string" && typeof value === "string")
  ) {
    return;
  }
  throw new Error(`Invalid snapshot value at ${path}`);
}

// Validate and normalize the entire frame before touching live renderables.
function normalizeSnapshot(update: PartialMessage<SceneUpdate>): Map<string, SceneEntity> {
  if (!Array.isArray(update.entities)) {
    throw new Error("Snapshot requires an entities array");
  }
  if (
    update.deletions != undefined &&
    (!Array.isArray(update.deletions) || update.deletions.length !== 0)
  ) {
    throw new Error("Snapshot does not support explicit deletions");
  }
  const entities = new Map<string, SceneEntity>();
  for (const item of update.entities) {
    if (typeof item?.id !== "string" || !item.id.trim() || entities.has(item.id)) {
      throw new Error(`Snapshot requires unique non-empty IDs, got ${item?.id}`);
    }
    for (const time of [item.timestamp, item.lifetime]) {
      if (time != undefined && (typeof time !== "object" || Array.isArray(time))) {
        throw new Error("Invalid snapshot time");
      }
    }
    for (const key of primitiveKeys) {
      const primitives = item[key];
      if (primitives == undefined) {
        continue;
      }
      if (!Array.isArray(primitives)) {
        throw new Error(`Expected an array of ${key}`);
      }
      for (const primitive of primitives) {
        if (primitive == undefined || typeof primitive !== "object" || Array.isArray(primitive)) {
          throw new Error(`Invalid snapshot primitive in ${key}`);
        }
      }
    }
    const entity = normalizeSceneEntity(item);
    if (entity.lifetime.sec !== 0 || entity.lifetime.nsec !== 0) {
      throw new Error("Snapshot requires zero lifetime");
    }
    if (
      !Number.isSafeInteger(entity.timestamp.sec) ||
      !Number.isSafeInteger(entity.timestamp.nsec) ||
      entity.timestamp.nsec < 0 ||
      entity.timestamp.nsec >= 1_000_000_000 ||
      typeof entity.frame_locked !== "boolean" ||
      typeof entity.frame_id !== "string"
    ) {
      throw new Error("Invalid snapshot timestamp or frame_id");
    }
    validateField(entity, sceneUpdateSchema.properties.entities.items, `entities[${entity.id}]`);
    entities.set(entity.id, entity);
  }
  return entities;
}

function normalizeSceneEntity(entity: PartialMessage<SceneEntity>): SceneEntity {
  return {
    timestamp: normalizeTime(entity.timestamp),
    frame_id: entity.frame_id ?? "",
    id: entity.id ?? "",
    lifetime: normalizeTime(entity.lifetime),
    frame_locked: entity.frame_locked ?? false,
    metadata: entity.metadata?.map((kv) => ({ key: kv?.key ?? "", value: kv?.value ?? "" })) ?? [],
    arrows: entity.arrows?.map(normalizeArrowPrimitive) ?? [],
    cubes: entity.cubes?.map(normalizeCubePrimitive) ?? [],
    spheres: entity.spheres?.map(normalizeSpherePrimitive) ?? [],
    cylinders: entity.cylinders?.map(normalizeCylinderPrimitive) ?? [],
    lines: entity.lines?.map(normalizeLinePrimitive) ?? [],
    triangles: entity.triangles?.map(normalizeTriangleListPrimitive) ?? [],
    texts: entity.texts?.map(normalizeTextPrimitive) ?? [],
    models: entity.models?.map(normalizeModelPrimitive) ?? [],
  };
}

function normalizeSceneEntityDeletion(
  entity: PartialMessage<SceneEntityDeletion>,
): SceneEntityDeletion {
  return {
    timestamp: normalizeTime(entity.timestamp),
    type: entity.type ?? SceneEntityDeletionType.MATCHING_ID,
    id: entity.id ?? "",
  };
}

function normalizeArrowPrimitive(
  arrow: PartialMessage<ArrowPrimitive> | undefined,
): ArrowPrimitive {
  return {
    pose: normalizePose(arrow?.pose),
    shaft_length: arrow?.shaft_length ?? 0.8,
    shaft_diameter: arrow?.shaft_diameter ?? 0.1,
    head_length: arrow?.head_length ?? 0.2,
    head_diameter: arrow?.head_diameter ?? 0.2,
    color: normalizeColorRGBA(arrow?.color),
  };
}

function normalizeCubePrimitive(cube: PartialMessage<CubePrimitive> | undefined): CubePrimitive {
  return {
    pose: normalizePose(cube?.pose),
    size: normalizeVector3(cube?.size),
    color: normalizeColorRGBA(cube?.color),
  };
}

function normalizeSpherePrimitive(
  sphere: PartialMessage<SpherePrimitive> | undefined,
): SpherePrimitive {
  return {
    pose: normalizePose(sphere?.pose),
    size: normalizeVector3(sphere?.size),
    color: normalizeColorRGBA(sphere?.color),
  };
}

function normalizeCylinderPrimitive(
  cylinder: PartialMessage<CylinderPrimitive> | undefined,
): CylinderPrimitive {
  return {
    pose: normalizePose(cylinder?.pose),
    size: normalizeVector3(cylinder?.size),
    bottom_scale: cylinder?.bottom_scale ?? 1,
    top_scale: cylinder?.top_scale ?? 1,
    color: normalizeColorRGBA(cylinder?.color),
  };
}

function normalizeLinePrimitive(line: PartialMessage<LinePrimitive> | undefined): LinePrimitive {
  return {
    type: line?.type ?? LineType.LINE_STRIP,
    pose: normalizePose(line?.pose),
    thickness: line?.thickness ?? 0.05,
    scale_invariant: line?.scale_invariant ?? false,
    points: line?.points?.map(normalizeVector3) ?? [],
    color: normalizeColorRGBA(line?.color),
    colors: normalizeColorRGBAs(line?.colors),
    indices: line?.indices?.map((idx) => idx ?? NaN) ?? [],
  };
}

function normalizeTriangleListPrimitive(
  triangles: PartialMessage<TriangleListPrimitive> | undefined,
): TriangleListPrimitive {
  return {
    pose: normalizePose(triangles?.pose),
    points: triangles?.points?.map(normalizeVector3) ?? [],
    color: normalizeColorRGBA(triangles?.color),
    colors: normalizeColorRGBAs(triangles?.colors),
    indices: triangles?.indices?.map((idx) => idx ?? NaN) ?? [],
  };
}

function normalizeTextPrimitive(text: PartialMessage<TextPrimitive> | undefined): TextPrimitive {
  return {
    pose: normalizePose(text?.pose),
    billboard: text?.billboard ?? true,
    font_size: text?.font_size ?? ((text?.scale_invariant ?? false) ? 16 : 0.25),
    scale_invariant: text?.scale_invariant ?? false,
    color: normalizeColorRGBA(text?.color),
    text: text?.text ?? "",
  };
}

function normalizeModelPrimitive(
  model: PartialMessage<ModelPrimitive> | undefined,
): ModelPrimitive {
  return {
    pose: normalizePose(model?.pose),
    scale: normalizeVector3(model?.scale),
    color: normalizeColorRGBA(model?.color),
    override_color: model?.override_color ?? false,
    url: model?.url ?? "",
    media_type: model?.media_type ?? "",
    data: normalizeByteArray(model?.data),
  };
}
