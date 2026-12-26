// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import memoizeWeak from "memoize-weak";

import { compare } from "@lichtblick/rostime";
import { Immutable, MessageEvent, Subscription, Topic } from "@lichtblick/suite";
import { RegisteredDataProcessor } from "@lichtblick/suite-base/context/ExtensionCatalogContext";
import { PlayerState, Topic as PlayerTopic } from "@lichtblick/suite-base/players/types";

const SCENE_SCHEMA = "foxglove.SceneUpdate";
const EMPTY_SCENE = { entities: [], deletions: [] };
const ZERO_TIME = { sec: 0, nsec: 0 };
const registrationIds = new WeakMap<RegisteredDataProcessor, number>();
let nextRegistrationId = 0;

type Output = {
  processor: RegisteredDataProcessor;
  output: RegisteredDataProcessor["outputs"][string];
  registrationId: number;
};

export const resolveProcessorOutputs = memoizeWeak(
  (
    topics: readonly PlayerTopic[],
    processors: readonly RegisteredDataProcessor[] | undefined,
    derivedTopics: ReadonlyMap<string, unknown>,
  ): ReadonlyMap<string, Output> => {
    const outputs = new Map<string, Output>();
    if (processors == undefined || processors.length === 0) {
      return outputs;
    }
    const conflicts = new Set(topics.map((topic) => topic.name));
    for (const processor of processors) {
      let registrationId = registrationIds.get(processor);
      if (registrationId == undefined) {
        registrationId = nextRegistrationId++;
        registrationIds.set(processor, registrationId);
      }
      for (const [key, output] of Object.entries(processor.outputs)) {
        const path = [processor.extensionNamespace ?? "", processor.extensionId, processor.id, key];
        const name = "/data-processor/" + path.map(encodeURIComponent).join("/");
        if (conflicts.has(name) || derivedTopics.has(name)) {
          outputs.delete(name);
        } else {
          outputs.set(name, { processor, output, registrationId });
          conflicts.add(name);
        }
      }
    }
    return outputs;
  },
);

type Snapshot = {
  registrationId: number;
  inputs: Readonly<Record<string, Immutable<MessageEvent> | undefined>>;
  status: string;
  failed: boolean;
  waiting: boolean;
};

function isSnapshot(message: unknown): message is { entities: unknown[] } {
  return (
    typeof message === "object" &&
    message != undefined &&
    "entities" in message &&
    Array.isArray(message.entities)
  );
}

export function createDataProcessorRuntime(): (
  outputs: ReadonlyMap<string, Output>,
  sortedTopics: readonly PlayerTopic[],
  subscriptions: readonly Subscription[],
  frame: readonly MessageEvent[] | undefined,
  playerState: Immutable<PlayerState> | undefined,
) => { topics: Topic[]; events: MessageEvent[] } {
  const values = new Map<string, MessageEvent>();
  const snapshots = new Map<string, Snapshot>();
  let previousFrame: readonly MessageEvent[] | undefined;
  let previousPlayerId: string | undefined;
  let previousSeekTime: number | undefined;
  let previousTopics = new Map<string, PlayerTopic>();

  return (outputs, sortedTopics, subscriptions, frame, playerState) => {
    const events: MessageEvent[] = [];
    const topics: Topic[] = [];
    const activeData = playerState?.activeData;
    const playerId = playerState?.playerId;
    const currentTime = activeData?.currentTime ?? ZERO_TIME;
    const seekPending = activeData?.seekPending === true;
    const reset = playerId !== previousPlayerId || activeData?.lastSeekTime !== previousSeekTime;
    previousPlayerId = playerId;
    previousSeekTime = activeData?.lastSeekTime;

    if (reset || seekPending) {
      values.clear();
    }
    if (outputs.size === 0) {
      values.clear();
      snapshots.clear();
      previousTopics.clear();
      previousFrame = frame;
      return { topics, events };
    }

    const enabled = new Set(subscriptions.map((sub) => sub.topic));
    const inputTopics = new Set<string>();
    const available = new Map(sortedTopics.map((topic) => [topic.name, topic]));
    for (const [name, { processor }] of outputs) {
      if (enabled.has(name)) {
        for (const input of Object.values(processor.inputs)) {
          if (available.has(input.topic)) {
            inputTopics.add(input.topic);
          }
        }
      }
    }
    for (const name of values.keys()) {
      if (
        !inputTopics.has(name) ||
        available.get(name)?.schemaName !== previousTopics.get(name)?.schemaName ||
        available.get(name)?.aliasedFromName !== previousTopics.get(name)?.aliasedFromName
      ) {
        values.delete(name);
      }
    }

    if (!seekPending && frame !== previousFrame) {
      for (const event of frame ?? []) {
        const previous = values.get(event.topic);
        if (
          inputTopics.has(event.topic) &&
          compare(event.receiveTime, currentTime) <= 0 &&
          (previous == undefined || compare(event.receiveTime, previous.receiveTime) >= 0)
        ) {
          values.set(event.topic, event);
        }
      }
    }
    previousFrame = frame;
    previousTopics = available;

    for (const name of snapshots.keys()) {
      if (!outputs.has(name) || !enabled.has(name)) {
        snapshots.delete(name);
      }
    }
    for (const [name, { processor, output, registrationId }] of outputs) {
      const snapshotSource = JSON.stringify([playerId, registrationId]);
      let status = "Off";
      let failed = false;
      let waiting = false;
      if (enabled.has(name)) {
        const required = output.requiredInputs ?? [];
        const missingTopics = required.filter(
          (key) => !available.has(processor.inputs[key]!.topic),
        );
        const waitingInputs = required.filter((key) => !values.has(processor.inputs[key]!.topic));
        const inputs = Object.fromEntries(
          Object.entries(processor.inputs).map(([key, input]) => [key, values.get(input.topic)]),
        );
        const previous = snapshots.get(name);
        let message: unknown;
        if (missingTopics.length > 0) {
          waiting = true;
          status =
            "Missing topic: " + missingTopics.map((key) => processor.inputs[key]!.topic).join(", ");
        } else if (seekPending) {
          waiting = true;
          status = "Waiting for seek";
        } else if (waitingInputs.length > 0) {
          waiting = true;
          status =
            "Waiting for messages: " +
            waitingInputs.map((key) => processor.inputs[key]!.topic).join(", ");
        } else if (
          !reset &&
          previous?.registrationId === registrationId &&
          Object.keys(inputs).every((key) => inputs[key] === previous.inputs[key]) &&
          !previous.waiting
        ) {
          status = previous.status;
          failed = previous.failed;
        } else {
          try {
            message = output.process({ inputs, currentTime });
            if (!isSnapshot(message)) {
              throw new Error("Processor output must be a SceneUpdate snapshot");
            }
            status = message.entities.length > 0 ? "Output available" : "No objects to render";
          } catch (error) {
            failed = true;
            status = error instanceof Error ? error.message : "Data processor failed";
            message = EMPTY_SCENE;
          }
        }

        if (
          message == undefined &&
          previous?.status === "Output available" &&
          status !== previous.status
        ) {
          message = EMPTY_SCENE;
        }
        if (message != undefined) {
          events.push({
            topic: name,
            schemaName: SCENE_SCHEMA,
            receiveTime: currentTime,
            sizeInBytes: 0,
            message,
            sceneUpdateMode: "snapshot",
            snapshotSource,
          });
        }
        snapshots.set(name, { registrationId, inputs, status, failed, waiting });
      }
      topics.push({
        name,
        schemaName: SCENE_SCHEMA,
        semanticLayer: output.semanticLayer,
        snapshotSource,
        processorOrigin: {
          extensionId: processor.extensionId,
          extensionNamespace: processor.extensionNamespace,
          status,
          failed,
        },
      });
    }
    return { topics, events };
  };
}
