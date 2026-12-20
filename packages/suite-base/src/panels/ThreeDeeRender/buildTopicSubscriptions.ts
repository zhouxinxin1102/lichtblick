// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import type { Subscription, Topic } from "@lichtblick/suite";

import type { IRenderer, ImageModeConfig, RendererConfig, RendererSubscription } from "./IRenderer";

export function buildTopicSubscriptions(
  topics: readonly Topic[],
  topicSettings: RendererConfig["topics"],
  annotations: ImageModeConfig["annotations"],
  schemaSubscriptions: IRenderer["schemaSubscriptions"],
  topicSubscriptions: IRenderer["topicSubscriptions"],
): Subscription[] {
  const newSubscriptions: Subscription[] = [];

  const addSubscription = (
    topic: Topic,
    rendererSubscription: RendererSubscription,
    convertTo?: string,
  ) => {
    let shouldSubscribe = rendererSubscription.shouldSubscribe?.(topic.name);
    if (shouldSubscribe == undefined) {
      if (topicSettings[topic.name]?.visible === true) {
        shouldSubscribe = true;
      } else if (annotations?.[topic.name]?.visible === true) {
        shouldSubscribe = true;
      } else {
        shouldSubscribe = false;
      }
    }
    if (shouldSubscribe) {
      const sampling =
        rendererSubscription.preload === true
          ? undefined
          : { mode: "latest-per-render-tick" as const };
      newSubscriptions.push({
        topic: topic.name,
        preload: rendererSubscription.preload,
        convertTo,
        sampling,
      });
    }
  };

  for (const topic of topics) {
    for (const rendererSubscription of topicSubscriptions.get(topic.name) ?? []) {
      addSubscription(topic, rendererSubscription);
    }
    for (const rendererSubscription of schemaSubscriptions.get(topic.schemaName) ?? []) {
      addSubscription(topic, rendererSubscription);
    }
    for (const schemaName of topic.convertibleTo ?? []) {
      for (const rendererSubscription of schemaSubscriptions.get(schemaName) ?? []) {
        addSubscription(topic, rendererSubscription, schemaName);
      }
    }
  }

  // Sort the list to make comparisons stable
  newSubscriptions.sort((a, b) => a.topic.localeCompare(b.topic));
  return newSubscriptions;
}
