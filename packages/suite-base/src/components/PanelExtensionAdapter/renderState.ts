// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import * as _ from "lodash-es";
import memoizeWeak from "memoize-weak";
import { Writable } from "ts-essentials";

import { compare, toSec } from "@lichtblick/rostime";
import {
  AppSettingValue,
  Immutable,
  MessageEvent,
  ParameterValue,
  RenderState,
  Subscription,
  Topic,
} from "@lichtblick/suite";
import { RegisteredDataProcessor } from "@lichtblick/suite-base/context/ExtensionCatalogContext";
import {
  EMPTY_GLOBAL_VARIABLES,
  GlobalVariables,
} from "@lichtblick/suite-base/hooks/useGlobalVariables";
import {
  MessageBlock,
  PlayerState,
  Topic as PlayerTopic,
} from "@lichtblick/suite-base/players/types";
import { HoverValue } from "@lichtblick/suite-base/types/hoverValue";
import { InstalledMessageConverter } from "@lichtblick/suite-base/types/messageConverters";

import { createDataProcessorRuntime, resolveProcessorOutputs } from "./dataProcessors";
import { resolveDerivedTopics, snapshotSource } from "./derivedTopics";
import {
  collateTopicSchemaConversions,
  convertMessage,
  forEachSortedArrays,
  mapDifference,
  TopicSchemaConversions,
} from "./messageProcessing";
import type { BuiltinRenderState, MessageConverterAlertHandler } from "./types";

const EmptyParameters = new Map<string, ParameterValue>();

export type RenderStateConfig = {
  topics: Record<string, unknown>;
};

export type BuilderRenderStateInput = Immutable<{
  appSettings: Map<string, AppSettingValue> | undefined;
  colorScheme: RenderState["colorScheme"] | undefined;
  currentFrame: MessageEvent[] | undefined;
  emitAlert?: MessageConverterAlertHandler;
  globalVariables: GlobalVariables;
  hoverValue: HoverValue | undefined;
  messageConverters?: readonly InstalledMessageConverter[];
  dataProcessors?: readonly RegisteredDataProcessor[];
  playerState: PlayerState | undefined;
  sharedPanelState: Record<string, unknown> | undefined;
  sortedTopics: readonly PlayerTopic[];
  sortedServices?: readonly string[];
  subscriptions: Subscription[];
  watchedFields: Set<string>;
  forceConversion: Set<string>;
  config?: RenderStateConfig | undefined;
}>;

type BuildRenderStateFn = (
  input: BuilderRenderStateInput,
) => Immutable<BuiltinRenderState> | undefined;

/**
 * initRenderStateBuilder creates a function that transforms render state input into a new
 * RenderState
 *
 * This function tracks previous input to determine what parts of the existing render state to
 * update or whether there are any updates
 *
 * @returns a function that accepts render state input and returns a new RenderState to render or
 * undefined if there's no update for rendering
 */
function initRenderStateBuilder(): BuildRenderStateFn {
  let prevVariables: Immutable<GlobalVariables> = EMPTY_GLOBAL_VARIABLES;
  let prevBlocks: undefined | Immutable<(undefined | MessageBlock)[]>;
  let prevSeekTime: number | undefined;
  let prevSortedTopics: BuilderRenderStateInput["sortedTopics"] | undefined;
  let prevMessageConverters: BuilderRenderStateInput["messageConverters"] | undefined;
  // eslint-disable-next-line no-unassigned-vars
  let prevSharedPanelState: BuilderRenderStateInput["sharedPanelState"];
  let prevCurrentFrame: Immutable<RenderState["currentFrame"]>;
  let prevCollatedConversions: undefined | TopicSchemaConversions;
  let previousPlayerId: string | undefined;
  const lastMessageByTopic = new Map<string, MessageEvent>();
  const runProcessors = createDataProcessorRuntime();
  let baseTopics: Topic[] | undefined;
  let previousProcessorTopics: Topic[] = [];

  // Pull these memoized versions into the closure so they are scoped to the lifetime of
  // the panel.
  const memoMapDifference = memoizeWeak(mapDifference);
  const memoCollateTopicSchemaConversions = memoizeWeak(collateTopicSchemaConversions);
  const memoResolveDerivedTopics = memoizeWeak(resolveDerivedTopics);
  const memoTopicsByName = memoizeWeak(
    (topics: readonly PlayerTopic[]) => new Map(topics.map((topic) => [topic.name, topic])),
  );

  const prevRenderState: Writable<Immutable<BuiltinRenderState>> = {};

  function updateRenderStateField<T>(
    field: keyof BuiltinRenderState,
    newValue: T,
    prevValue: T,
    shouldRender: { value: boolean },
  ): void {
    if (newValue !== prevValue) {
      (prevRenderState[field] as T) = newValue;
      shouldRender.value = true;
    }
  }

  return function buildRenderState(input: BuilderRenderStateInput) {
    const {
      appSettings,
      colorScheme,
      currentFrame,
      emitAlert,
      globalVariables,
      hoverValue,
      messageConverters,
      dataProcessors,
      playerState,
      sharedPanelState,
      sortedTopics,
      sortedServices,
      subscriptions,
      watchedFields,
      forceConversion,
      config,
    } = input;

    const configTopics = config?.topics ?? {};

    const topicsByName = memoTopicsByName(sortedTopics);
    const previousTopicsByName = prevSortedTopics && memoTopicsByName(prevSortedTopics);
    const conversionContext = (sourceEvent: Immutable<MessageEvent>) => ({
      emitAlert,
      sourceEvent,
      playerId: playerState?.playerId,
      aliasedFromName: topicsByName.get(sourceEvent.topic)?.aliasedFromName,
    });

    // Should render indicates whether any fields of render state are updated
    const shouldRender = { value: false };

    // Hoisted active data to shorten some of the code below that repeatedly uses active data
    const activeData = playerState?.activeData;

    // The render state starts with the previous render state and changes are applied as detected
    const renderState = prevRenderState;
    const previousOutputFrame = renderState.currentFrame;
    const previousBaseTopics = baseTopics;

    const collatedConversions = memoCollateTopicSchemaConversions(
      subscriptions,
      sortedTopics,
      messageConverters,
    );
    const { unconvertedSubscriptionTopics, topicSchemaConverters } = collatedConversions;
    const derivedTopics = memoResolveDerivedTopics(sortedTopics, messageConverters);
    const subscribedSourceTopics = new Set(
      subscriptions.map(
        (subscription) =>
          derivedTopics.get(subscription.topic)?.sourceTopic.name ?? subscription.topic,
      ),
    );
    const conversionsChanged = prevCollatedConversions !== collatedConversions;
    const newConverters = memoMapDifference(
      topicSchemaConverters,
      prevCollatedConversions?.topicSchemaConverters,
    );

    const variablesChanged = globalVariables !== prevVariables;

    const playerChanged = previousPlayerId !== playerState?.playerId;
    previousPlayerId = playerState?.playerId;
    if (
      playerChanged ||
      activeData?.seekPending === true ||
      prevSeekTime !== activeData?.lastSeekTime
    ) {
      lastMessageByTopic.clear();
    }
    // A paused re-subscription must wait for the pipeline's fresh source event after this
    // panel has dropped its last branch of that source. Keep the event while another branch
    // (including raw) still subscribes to the same physical topic.
    for (const topic of lastMessageByTopic.keys()) {
      if (
        !subscribedSourceTopics.has(topic) ||
        previousTopicsByName?.get(topic)?.aliasedFromName !==
          topicsByName.get(topic)?.aliasedFromName
      ) {
        lastMessageByTopic.delete(topic);
      }
    }

    if (watchedFields.has("dataSourceId")) {
      updateRenderStateField(
        "dataSourceId",
        playerState?.playerId,
        renderState.dataSourceId,
        shouldRender,
      );
    }

    if (watchedFields.has("seekPending")) {
      updateRenderStateField(
        "seekPending",
        activeData?.seekPending,
        renderState.seekPending,
        shouldRender,
      );
    }

    if (watchedFields.has("didSeek")) {
      updateRenderStateField(
        "didSeek",
        prevSeekTime !== activeData?.lastSeekTime,
        renderState.didSeek,
        shouldRender,
      );
      prevSeekTime = activeData?.lastSeekTime;
    }

    if (watchedFields.has("parameters")) {
      updateRenderStateField(
        "parameters",
        activeData?.parameters ?? EmptyParameters,
        renderState.parameters,
        shouldRender,
      );
    }

    if (watchedFields.has("sharedPanelState")) {
      updateRenderStateField(
        "sharedPanelState",
        sharedPanelState,
        prevSharedPanelState,
        shouldRender,
      );
    }

    if (watchedFields.has("variables")) {
      if (variablesChanged) {
        shouldRender.value = true;
        renderState.variables = new Map(Object.entries(globalVariables));
      }
    }

    if (watchedFields.has("topics")) {
      if (
        renderState.topics == undefined ||
        playerChanged ||
        sortedTopics !== prevSortedTopics ||
        prevMessageConverters !== messageConverters
      ) {
        shouldRender.value = true;

        const topics = sortedTopics.map((topic): Topic => {
          const newTopic: Topic = {
            name: topic.name,
            schemaName: topic.schemaName ?? "",
          };

          if (messageConverters) {
            const convertibleTo: string[] = [];

            // find any converters that can convert _from_ the schema name of the topic
            // the _to_ names of the converter become additional schema names for the topic entry
            for (const converter of messageConverters) {
              if (
                converter.outputTopicSuffix == undefined &&
                converter.fromSchemaName === topic.schemaName &&
                (converter.fromTopic == undefined || converter.fromTopic === topic.name)
              ) {
                if (!convertibleTo.includes(converter.toSchemaName)) {
                  convertibleTo.push(converter.toSchemaName);
                }
              }
            }

            if (convertibleTo.length > 0) {
              newTopic.convertibleTo = convertibleTo;
            }
          }

          return newTopic;
        });

        baseTopics = [
          ...topics,
          ...Array.from(
            derivedTopics.values(),
            ({ name, converter, sourceTopic }): Topic => ({
              derivedOrigin: {
                sourceTopic: sourceTopic.name,
                sourceSchema: converter.fromSchemaName,
                extensionId: converter.extensionId,
                extensionNamespace: converter.extensionNamespace,
              },
              semanticLayer: converter.semanticLayer,
              ...(converter.sceneUpdateMode === "snapshot" && {
                snapshotSource: snapshotSource(
                  playerState?.playerId,
                  sourceTopic.name,
                  sourceTopic.schemaName,
                  converter,
                  sourceTopic.aliasedFromName,
                ),
              }),
              name,
              schemaName: converter.toSchemaName,
            }),
          ),
        ];
      }
    }

    if (watchedFields.has("services")) {
      updateRenderStateField("services", sortedServices ?? [], renderState.services, shouldRender);
    }

    if (watchedFields.has("currentFrame")) {
      if (currentFrame && currentFrame !== prevCurrentFrame) {
        // If we have a new frame, emit that frame and process all messages on that frame.
        // Unconverted messages are only processed on a new frame.
        const postProcessedFrame: MessageEvent[] = [];
        for (const messageEvent of currentFrame) {
          if (unconvertedSubscriptionTopics.has(messageEvent.topic)) {
            postProcessedFrame.push(messageEvent);
          }

          const schemaName = topicsByName.get(messageEvent.topic)?.schemaName;
          if (schemaName) {
            convertMessage(
              { ...messageEvent, topicConfig: configTopics[messageEvent.topic] },
              topicSchemaConverters,
              postProcessedFrame,
              { ...globalVariables } as Readonly<GlobalVariables>,
              conversionContext(messageEvent),
            );
          }
          if (subscribedSourceTopics.has(messageEvent.topic)) {
            lastMessageByTopic.set(messageEvent.topic, messageEvent);
          }
        }
        renderState.currentFrame = postProcessedFrame;
        shouldRender.value = true;
      } else if (conversionsChanged) {
        // If we don't have a new frame but our conversions have changed, run
        // only the new conversions on our most recent message on each topic.
        const postProcessedFrame: MessageEvent[] = [];
        for (const messageEvent of lastMessageByTopic.values()) {
          const schemaName = topicsByName.get(messageEvent.topic)?.schemaName;
          if (schemaName) {
            convertMessage(
              { ...messageEvent, topicConfig: configTopics[messageEvent.topic] },
              newConverters,
              postProcessedFrame,
              { ...globalVariables } as Readonly<GlobalVariables>,
              conversionContext(messageEvent),
            );
          }
        }
        renderState.currentFrame = postProcessedFrame;
        shouldRender.value = true;
      } else if (variablesChanged) {
        // If we don't have a new frame but our variables have changed, run
        // all conversions on our most recent message on each topic.
        const postProcessedFrame: MessageEvent[] = [];
        for (const messageEvent of lastMessageByTopic.values()) {
          const schemaName = topicsByName.get(messageEvent.topic)?.schemaName;
          if (schemaName) {
            convertMessage(
              { ...messageEvent, topicConfig: configTopics[messageEvent.topic] },
              topicSchemaConverters,
              postProcessedFrame,
              { ...globalVariables } as Readonly<GlobalVariables>,
              conversionContext(messageEvent),
            );
          }
        }
        renderState.currentFrame = postProcessedFrame;
        shouldRender.value = true;
      } else if (currentFrame !== prevCurrentFrame) {
        // Otherwise if we're replacing a non-empty frame with an empty frame and
        // conversions haven't changed, include the empty frame in the new render state.
        renderState.currentFrame = currentFrame;
        shouldRender.value = true;
      }

      prevCurrentFrame = currentFrame;
    }

    if (watchedFields.has("allFrames")) {
      // Rebuild allFrames if we have new blocks or if our conversions have changed.
      const newBlocks = playerState?.progress.messageCache?.blocks;
      if ((newBlocks != undefined && prevBlocks !== newBlocks) || conversionsChanged) {
        shouldRender.value = true;
        const blocksToProcess = newBlocks ?? prevBlocks ?? [];
        const frames: MessageEvent[] = (renderState.allFrames = []);
        const preloadSubscriptions = subscriptions.filter((sub) => sub.preload === true);
        const sourcesWithDerivedPreload = new Set(
          preloadSubscriptions.flatMap((sub) => {
            const source = derivedTopics.get(sub.topic)?.sourceTopic.name;
            return source == undefined ? [] : [source];
          }),
        );
        const preloadConversions = memoCollateTopicSchemaConversions(
          subscriptions.filter(
            (sub) =>
              sub.preload === true ||
              (!derivedTopics.has(sub.topic) && !sourcesWithDerivedPreload.has(sub.topic)),
          ),
          sortedTopics,
          messageConverters,
        );
        // only populate allFrames with topics that the panel wants to preload
        const topicsToPreloadForPanel = Array.from(
          new Set<string>(
            preloadSubscriptions.map(
              (sub) => derivedTopics.get(sub.topic)?.sourceTopic.name ?? sub.topic,
            ),
          ),
        );

        for (const block of blocksToProcess) {
          if (!block) {
            continue;
          }

          // Given that messagesByTopic should be in order by receiveTime, we need to
          // combine all of the messages into a single array and sorted by receive time.
          forEachSortedArrays(
            topicsToPreloadForPanel.map((topic) => block.messagesByTopic[topic] ?? []),
            (a, b) => compare(a.receiveTime, b.receiveTime),
            (messageEvent) => {
              // Message blocks may contain topics that we are not subscribed to so we
              // need to filter those out. We use unconvertedSubscriptionTopics to
              // determine if we should include the message event. Clients expect
              // allFrames to be a complete set of messages for all subscribed topics so
              // we include all unconverted and converted messages, unlike in
              // currentFrame.
              if (preloadConversions.unconvertedSubscriptionTopics.has(messageEvent.topic)) {
                frames.push(messageEvent);
              }

              const schemaName = topicsByName.get(messageEvent.topic)?.schemaName;
              if (schemaName) {
                convertMessage(
                  { ...messageEvent, topicConfig: configTopics[messageEvent.topic] },
                  preloadConversions.topicSchemaConverters,
                  frames,
                  undefined,
                  conversionContext(messageEvent),
                );
              }
            },
          );
        }
      }
      prevBlocks = newBlocks;
    }

    if (watchedFields.has("currentTime")) {
      updateRenderStateField(
        "currentTime",
        activeData?.currentTime,
        renderState.currentTime,
        shouldRender,
      );
    }

    if (watchedFields.has("startTime")) {
      updateRenderStateField(
        "startTime",
        activeData?.startTime,
        renderState.startTime,
        shouldRender,
      );
    }

    if (watchedFields.has("endTime")) {
      updateRenderStateField("endTime", activeData?.endTime, renderState.endTime, shouldRender);
    }

    if (watchedFields.has("previewTime")) {
      const startTime = activeData?.startTime;
      const newPreviewTime =
        startTime != undefined && hoverValue != undefined
          ? toSec(startTime) + hoverValue.value
          : undefined;
      updateRenderStateField("previewTime", newPreviewTime, renderState.previewTime, shouldRender);
    }

    if (watchedFields.has("colorScheme")) {
      updateRenderStateField("colorScheme", colorScheme, renderState.colorScheme, shouldRender);
    }

    if (watchedFields.has("appSettings")) {
      updateRenderStateField("appSettings", appSettings, renderState.appSettings, shouldRender);
    }

    if (forceConversion.size > 0) {
      const postProcessedFrame: MessageEvent[] = [];

      for (const topic of forceConversion) {
        const messageEvent = lastMessageByTopic.get(topic);

        if (messageEvent == undefined) {
          continue;
        }

        convertMessage(
          { ...messageEvent, topicConfig: configTopics[topic] },
          topicSchemaConverters,
          postProcessedFrame,
          undefined,
          conversionContext(messageEvent),
        );
      }

      renderState.currentFrame = postProcessedFrame;
      shouldRender.value = true;
    }

    if ((dataProcessors?.length ?? 0) > 0 || previousProcessorTopics.length > 0) {
      const result = runProcessors(
        resolveProcessorOutputs(sortedTopics, dataProcessors, derivedTopics),
        sortedTopics,
        subscriptions,
        currentFrame,
        playerState,
      );
      if (!_.isEqual(result.topics, previousProcessorTopics)) {
        previousProcessorTopics = result.topics;
        if (watchedFields.has("topics")) {
          renderState.topics = [...(baseTopics ?? []), ...previousProcessorTopics];
          shouldRender.value = true;
        }
      }
      if (result.events.length > 0 && watchedFields.has("currentFrame")) {
        const newFrame =
          renderState.currentFrame !== previousOutputFrame ? renderState.currentFrame : undefined;
        renderState.currentFrame = [...(newFrame ?? []), ...result.events];
        shouldRender.value = true;
      }
    }
    if (baseTopics !== previousBaseTopics && watchedFields.has("topics")) {
      renderState.topics =
        previousProcessorTopics.length > 0
          ? [...(baseTopics ?? []), ...previousProcessorTopics]
          : baseTopics;
    }

    // Update the prev fields with the latest values at the end of all the watch steps
    // Several of the watch steps depend on the comparison against prev and new values
    prevSortedTopics = sortedTopics;
    prevMessageConverters = messageConverters;
    prevCollatedConversions = collatedConversions;
    prevVariables = globalVariables;

    if (!shouldRender.value) {
      return undefined;
    }

    return renderState;
  };
}

export { initRenderStateBuilder };
