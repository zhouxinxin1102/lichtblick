// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import Logger from "@lichtblick/log";
import { Topic } from "@lichtblick/suite-base/players/types";
import { InstalledMessageConverter } from "@lichtblick/suite-base/types/messageConverters";

const log = Logger.getLogger(__filename);

// Matching topic descriptors and converted events need the same registration identity.
// Weak keys allow removed converter implementations to be collected.
const converterIds = new WeakMap<InstalledMessageConverter["converter"], number>();
let nextConverterId = 0;

export type DerivedTopic = {
  name: string;
  sourceTopic: Topic;
  converter: InstalledMessageConverter;
};

export function snapshotSource(
  playerId: string | undefined,
  sourceTopic: string,
  schemaName: string | undefined,
  converter: InstalledMessageConverter,
  aliasedFromName?: string,
): string {
  let converterId = converterIds.get(converter.converter);
  if (converterId == undefined) {
    converterId = nextConverterId++;
    converterIds.set(converter.converter, converterId);
  }
  return JSON.stringify([
    playerId,
    sourceTopic,
    aliasedFromName,
    schemaName,
    converter.extensionNamespace,
    converter.extensionId,
    converter.toSchemaName,
    converterId,
  ])!;
}

export function derivedTopicName(sourceTopic: string, suffix: string): string {
  return `${sourceTopic}/${suffix}`;
}

/** Resolve registrations once by their source schema; reject ambiguous names and real-topic collisions. */
export function resolveDerivedTopics(
  topics: readonly Topic[],
  converters: readonly InstalledMessageConverter[] | undefined,
): Map<string, DerivedTopic> {
  const result = new Map<string, DerivedTopic>();
  const conflicts = new Set<string>();
  const realNames = new Set(topics.map((topic) => topic.name));
  for (const sourceTopic of topics) {
    for (const converter of converters ?? []) {
      const suffix = converter.outputTopicSuffix;
      if (suffix == undefined || converter.fromSchemaName !== sourceTopic.schemaName ||
        (converter.fromTopic != undefined && converter.fromTopic !== sourceTopic.name)) {
        continue;
      }
      const name = derivedTopicName(sourceTopic.name, suffix);
      if (realNames.has(name) || result.has(name)) {
        conflicts.add(name);
        result.delete(name);
        continue;
      }
      if (!conflicts.has(name)) {
        result.set(name, { name, sourceTopic, converter });
      }
    }
  }
  for (const name of conflicts) {
    log.error(`Derived converter topic ${name} collides with another topic or converter`);
  }
  return result;
}
