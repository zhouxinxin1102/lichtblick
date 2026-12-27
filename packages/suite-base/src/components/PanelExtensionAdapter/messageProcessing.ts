// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import * as _ from "lodash-es";
import { Opaque } from "ts-essentials";

import {
  EntitySourceReference,
  Immutable,
  MessageEvent,
  MessageConverterContext,
  Subscription,
} from "@lichtblick/suite";
import { GlobalVariables } from "@lichtblick/suite-base/hooks/useGlobalVariables";
import { Topic as PlayerTopic } from "@lichtblick/suite-base/players/types";
import { InstalledMessageConverter } from "@lichtblick/suite-base/types/messageConverters";
import { sourceReference } from "@lichtblick/suite-base/util/entitySources";
import { formatTimeRaw } from "@lichtblick/suite-base/util/time";

import { derivedTopicName, resolveDerivedTopics, snapshotSource } from "./derivedTopics";
import type { MessageConverterAlertHandler } from "./types";

// Branded string to ensure that users go through the `converterKey` function to compute a lookup key
export type ConverterKey = Opaque<string, "ConverterKey">;

type TopicSchemaConverterMap = Map<ConverterKey, InstalledMessageConverter[]>;

type ConvertMessageContext = {
  playerId?: string;
  emitAlert?: MessageConverterAlertHandler;
  sourceEvent?: Immutable<MessageEvent>;
  aliasedFromName?: string;
};

// Create a string lookup key from a message event
//
// The string key uses a newline delimeter to avoid producting the same key for topic/schema name
// values that might concatenate to the same string. i.e. "topic" "schema" and "topics" "chema".
function converterKey(topic: string, schema: string): ConverterKey {
  return (topic + "\n" + schema) as ConverterKey;
}

/**
 * Convert message into convertedMessages using the keyed converters. Modifies
 * convertedMessages in place for efficiency.
 */
export function convertMessage(
  messageEvent: Immutable<MessageEvent>,
  converters: Immutable<TopicSchemaConverterMap>,
  convertedMessages: MessageEvent[],
  globalVariables?: Readonly<GlobalVariables>,
  context?: ConvertMessageContext,
): void {
  const key = converterKey(messageEvent.topic, messageEvent.schemaName);
  const matchedConverters = converters.get(key);
  for (const converter of matchedConverters ?? []) {
    const emitAlert: MessageConverterContext["emitAlert"] = (alert, alertId) => {
      context?.emitAlert?.(converter, alert, alertId);
    };
    const originalMessageEvent =
      converter.outputTopicSuffix == undefined &&
      converter.toSchemaName !== "foxglove.ImageAnnotations"
        ? messageEvent
        : (context?.sourceEvent ?? messageEvent);
    const eligible =
      converter.outputTopicSuffix != undefined &&
      converter.sceneUpdateMode === "snapshot" &&
      converter.toSchemaName === "foxglove.SceneUpdate";
    const entitySources: Record<string, EntitySourceReference[]> = Object.create(null);
    const annotationReferences =
      converter.toSchemaName === "foxglove.ImageAnnotations"
        ? new Map<
            string,
            {
              path: readonly ["circles" | "points" | "texts", number];
              references: EntitySourceReference[];
            }
          >()
        : undefined;
    let collecting = true;
    const converterContext: MessageConverterContext = {
      ...(eligible && {
        addEntitySource: (entityId: string, path: readonly (string | number)[], label?: string) => {
          if (!collecting) {
            return;
          }
          if (typeof entityId !== "string") {
            emitAlert({ severity: "warn", message: "Invalid source entity ID" }, "entitySource");
            return;
          }
          const reference = sourceReference(originalMessageEvent.message, path, label);
          (entitySources[entityId] ??= []).push(reference);
          if (reference.error) {
            emitAlert({ severity: "warn", message: reference.error }, "entitySource");
          }
        },
      }),
      ...(annotationReferences && {
        addAnnotationSource: (path: unknown, sourcePath, label) => {
          if (!collecting) {
            return;
          }
          const components: unknown[] = Array.isArray(path) ? path : [];
          const [field, index] = components;
          if (
            (field !== "circles" && field !== "points" && field !== "texts") ||
            typeof index !== "number" ||
            !Number.isSafeInteger(index) ||
            index < 0 ||
            components.length !== 2
          ) {
            emitAlert(
              { severity: "warn", message: "Invalid output annotation path" },
              "annotationSource",
            );
            return;
          }
          const annotationKey = JSON.stringify([field, index])!;
          const entry = annotationReferences.get(annotationKey) ?? {
            path: [field, index],
            references: [],
          };
          const reference = sourceReference(originalMessageEvent.message, sourcePath, label);
          entry.references.push(reference);
          annotationReferences.set(annotationKey, entry);
          if (reference.error) {
            emitAlert({ severity: "warn", message: reference.error }, "annotationSource");
          }
        },
      }),
      emitAlert,
    };
    try {
      const convertedMessage = converter.converter(
        messageEvent.message,
        messageEvent,
        globalVariables,
        converterContext,
      );
      collecting = false;
      // If the converter returns _undefined_ or _null_ the message is skipped
      if (convertedMessage == undefined) {
        continue;
      }
      if (eligible) {
        const entities = (convertedMessage as { entities?: ({ id?: unknown } | undefined)[] })
          .entities;
        const ids = new Set(Array.isArray(entities) ? entities.map((entity) => entity?.id) : []);
        for (const id of Object.keys(entitySources)) {
          if (!ids.has(id)) {
            delete entitySources[id];
            emitAlert(
              { severity: "warn", message: `Source reference for unknown entity: ${id}` },
              "entitySource",
            );
          }
        }
      }
      let annotationSources: Record<string, EntitySourceReference[]> | undefined;
      for (const [annotationKey, { path, references }] of annotationReferences ?? []) {
        const [field, index] = path;
        const entries = (convertedMessage as Partial<Record<typeof field, unknown>>)[field];
        if (
          Array.isArray(entries) &&
          Object.hasOwn(entries, index) &&
          entries[index] != undefined
        ) {
          (annotationSources ??= Object.create(null))[annotationKey] = references;
        } else {
          emitAlert(
            { severity: "warn", message: "Source reference for unknown annotation" },
            "annotationSource",
          );
        }
      }
      convertedMessages.push({
        ...(eligible && { entitySources }),
        ...(annotationSources && { annotationSources }),
        topic:
          converter.outputTopicSuffix == undefined
            ? messageEvent.topic
            : derivedTopicName(messageEvent.topic, converter.outputTopicSuffix),
        schemaName: converter.toSchemaName,
        ...(converter.sceneUpdateMode === "snapshot" && {
          sceneUpdateMode: converter.sceneUpdateMode,
          snapshotSource: snapshotSource(
            context?.playerId,
            messageEvent.topic,
            messageEvent.schemaName,
            converter,
            context?.aliasedFromName,
          ),
        }),
        receiveTime: messageEvent.receiveTime,
        message: convertedMessage,
        originalMessageEvent,
        sizeInBytes: messageEvent.sizeInBytes,
        topicConfig: messageEvent.topicConfig,
      });
    } catch (e) {
      collecting = false;
      const error =
        e instanceof Error ? e : new Error(typeof e === "string" ? e : JSON.stringify(e));
      emitAlert(
        {
          severity: "error",
          message: `Uncaught error in message converter (${converter.extensionId}) at ${formatTimeRaw(messageEvent.receiveTime)}`,
          error,
        },
        `messageConverterError-${converter.extensionId}`,
      );
    }
  }
}

/**
 * Returns a new map consisting of all items in `a` not present in `b`.
 */
export function mapDifference<K, V>(a: Map<K, V[]>, b: undefined | Map<K, V[]>): Map<K, V[]> {
  const result = new Map<K, V[]>();
  for (const [key, value] of a.entries()) {
    const newValues = _.difference(value, b?.get(key) ?? []);
    if (newValues.length > 0) {
      result.set(key, newValues);
    }
  }
  return result;
}

export type TopicSchemaConversions = {
  // Topics which we are subscribed without a conversion, these are topics we
  // want to receive the original message.
  unconvertedSubscriptionTopics: Set<string>;

  // When a subscription with a convertTo exists, we use this map to lookup a
  // converter which can produce the desired output message schema. The keys for
  // the map are `topic + input schema`.
  //
  // This allows the runtime message event handler logic which builds
  // currentFrame and allFrames to lookup whether the incoming message event has
  // converters to run by looking up the topic + schema of the message event in
  // this map.
  topicSchemaConverters: TopicSchemaConverterMap;
};

/**
 * Builds a set of topics we can render without conversion and a map of
 * converterKey -> converter arguments we use to produce converted messages.
 *
 * This will be memoized for performance so the inputs should be stable.
 */
export function collateTopicSchemaConversions(
  subscriptions: readonly Subscription[],
  sortedTopics: readonly PlayerTopic[],
  messageConverters: undefined | readonly InstalledMessageConverter[],
): TopicSchemaConversions {
  const topicSchemaConverters: TopicSchemaConverterMap = new Map();
  const unconvertedSubscriptionTopics = new Set<string>();
  const derivedTopics = resolveDerivedTopics(sortedTopics, messageConverters);

  // Bin the subscriptions into two sets: those which want a conversion and those that do not.
  //
  // For the subscriptions that want a conversion, if the topic schemaName matches the requested
  // convertTo, then we don't need to do a conversion.
  for (const subscription of subscriptions) {
    const derived = derivedTopics.get(subscription.topic);
    if (derived) {
      if (
        subscription.convertTo != undefined &&
        subscription.convertTo !== derived.converter.toSchemaName
      ) {
        continue;
      }
      const key = converterKey(
        derived.sourceTopic.name,
        derived.sourceTopic.schemaName ?? "<no-schema>",
      );
      const selected = topicSchemaConverters.get(key) ?? [];
      if (!selected.includes(derived.converter)) {
        selected.push(derived.converter);
        topicSchemaConverters.set(key, selected);
      }
      continue;
    }
    if (!subscription.convertTo) {
      unconvertedSubscriptionTopics.add(subscription.topic);
      continue;
    }

    // If the convertTo is the same as the original schema for the topic then we don't need to
    // perform a conversion.
    const noConversion = sortedTopics.find(
      (topic) => topic.name === subscription.topic && topic.schemaName === subscription.convertTo,
    );
    if (noConversion) {
      unconvertedSubscriptionTopics.add(noConversion.name);
      continue;
    }

    // Since we don't have an existing topic with out destination schema we need to find
    // a converter that will convert from the topic to the desired schema
    const subscriberTopic = sortedTopics.find((topic) => topic.name === subscription.topic);
    if (!subscriberTopic) {
      continue;
    }

    const key = converterKey(subscription.topic, subscriberTopic.schemaName ?? "<no-schema>");
    let existingConverters = topicSchemaConverters.get(key);

    // We've already stored a converter for this topic to convertTo
    const haveConverter = existingConverters?.find(
      (conv) => conv.outputTopicSuffix == undefined && conv.toSchemaName === subscription.convertTo,
    );
    if (haveConverter) {
      continue;
    }

    // Find a converter that can go from the original topic schema to the target schema
    const converters = (messageConverters ?? []).filter(
      (conv) =>
        conv.outputTopicSuffix == undefined &&
        conv.fromSchemaName === subscriberTopic.schemaName &&
        (conv.fromTopic == undefined || conv.fromTopic === subscriberTopic.name) &&
        conv.toSchemaName === subscription.convertTo,
    );
    // Prefer 'local' converters over 'org' provided ones
    const converter = _.minBy(converters, (conv) => conv.extensionNamespace ?? "unknown");

    if (converter) {
      existingConverters ??= [];
      existingConverters.push(converter);
      topicSchemaConverters.set(key, existingConverters);
    }
  }

  return { unconvertedSubscriptionTopics, topicSchemaConverters };
}

/**
 * Function to iterate and call function over multiple sorted arrays in sorted order across all items in all arrays.
 * Time complexity is O(t*n) where t is the number of arrays and n is the total number of items in all arrays.
 * Space complexity is O(t) where t is the number of arrays.
 * @param arrays - sorted arrays to iterate over
 * @param compareFn - function called to compare items in arrays. Returns a positive value if left is larger than right,
 *  a negative value if right is larger than left, or zero if both are equal
 * @param forEach - callback to be executed on all items in the arrays to iterate over in sorted order across all arrays
 */
export function forEachSortedArrays<Item>(
  arrays: Immutable<Item[][]>,
  compareFn: (a: Immutable<Item>, b: Immutable<Item>) => number,
  forEach: (item: Immutable<Item>) => void,
): void {
  const cursors: number[] = Array(arrays.length).fill(0);
  if (arrays.length === 0) {
    return;
  }
  for (;;) {
    let minCursorIndex: number | undefined = undefined;
    for (let i = 0; i < cursors.length; i++) {
      const cursor = cursors[i]!;
      const array = arrays[i]!;
      if (cursor >= array.length) {
        continue;
      }
      const item = array[cursor]!;
      if (minCursorIndex == undefined) {
        minCursorIndex = i;
      } else {
        const minItem = arrays[minCursorIndex]![cursors[minCursorIndex]!]!;
        if (compareFn(item, minItem) < 0) {
          minCursorIndex = i;
        }
      }
    }
    if (minCursorIndex == undefined) {
      break;
    }
    const minItem = arrays[minCursorIndex]![cursors[minCursorIndex]!];
    if (minItem != undefined) {
      forEach(minItem);
      cursors[minCursorIndex]!++;
    } else {
      break;
    }
  }
}
