// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/
//
// This file incorporates work covered by the following copyright and
// permission notice:
//
//   Copyright 2018-2021 Cruise LLC
//
//   This source code is licensed under the Apache License, Version 2.0,
//   found at http://www.apache.org/licenses/LICENSE-2.0
//   You may not use this file except in compliance with the License.

import { Button } from "@mui/material";
import { useSnackbar } from "notistack";
import {
  PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useSyncExternalStore,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useLatest, useMountedState } from "react-use";

import { useWarnImmediateReRender } from "@lichtblick/hooks";
import Logger from "@lichtblick/log";
import { Immutable } from "@lichtblick/suite";
import { MessagePipelineProvider } from "@lichtblick/suite-base/components/MessagePipeline";
import { useAnalytics } from "@lichtblick/suite-base/context/AnalyticsContext";
import {
  LayoutState,
  useCurrentLayoutSelector,
} from "@lichtblick/suite-base/context/CurrentLayoutContext";
import { ExtensionCatalogContext } from "@lichtblick/suite-base/context/ExtensionCatalogContext";
import { usePerformance } from "@lichtblick/suite-base/context/PerformanceContext";
import PlayerSelectionContext, {
  DataSourceArgs,
  IDataSourceFactory,
  PlayerSelection,
  TimelineSettings,
} from "@lichtblick/suite-base/context/PlayerSelectionContext";
import {
  UserScriptStore,
  useUserScriptState,
} from "@lichtblick/suite-base/context/UserScriptStateContext";
import { withDataLoaders } from "@lichtblick/suite-base/dataSources/DataLoaderFactory";
import { withRecordedSources } from "@lichtblick/suite-base/dataSources/RecordedSourceFactory";
import { GlobalVariables } from "@lichtblick/suite-base/hooks/useGlobalVariables";
import useIndexedDbRecents, {
  RecentRecord,
} from "@lichtblick/suite-base/hooks/useIndexedDbRecents";
import AnalyticsMetricsCollector from "@lichtblick/suite-base/players/AnalyticsMetricsCollector";
import {
  TopicAliasFunctions,
  TopicAliasingPlayer,
} from "@lichtblick/suite-base/players/TopicAliasingPlayer/TopicAliasingPlayer";
import UserScriptPlayer from "@lichtblick/suite-base/players/UserScriptPlayer";
import { Player } from "@lichtblick/suite-base/players/types";
import { UserScripts } from "@lichtblick/suite-base/types/panels";
import { mergeMultipleFileNames } from "@lichtblick/suite-base/util/mergeMultipleFileName";

import type { WorkbenchOptions } from "@lichtblick/suite-base/workbench/types";
import { ViewerPopupBlockedError } from "@lichtblick/suite-base/workbench/webViewer";

const log = Logger.getLogger(__filename);

type PlayerManagerProps = {
  playerSources: readonly IDataSourceFactory[];
  workbench?: WorkbenchOptions;
};

const EMPTY_USER_NODES: UserScripts = Object.freeze({});
const EMPTY_GLOBAL_VARIABLES: GlobalVariables = Object.freeze({});

const userScriptsSelector = (state: LayoutState) =>
  state.selectedLayout?.data?.userNodes ?? EMPTY_USER_NODES;
const globalVariablesSelector = (state: LayoutState) =>
  state.selectedLayout?.data?.globalVariables ?? EMPTY_GLOBAL_VARIABLES;
const isLayoutLoadingSelector = (state: LayoutState) => state.selectedLayout?.loading ?? false;

const selectUserScriptActions = (store: UserScriptStore) => store.actions;

export default function PlayerManager(
  props: PropsWithChildren<PlayerManagerProps>,
): React.JSX.Element {
  const { children } = props;

  const perfRegistry = usePerformance();

  useWarnImmediateReRender();

  const userScriptActions = useUserScriptState(selectUserScriptActions);

  const isMounted = useMountedState();

  const analytics = useAnalytics();
  const metricsCollector = useMemo(() => new AnalyticsMetricsCollector(analytics), [analytics]);

  const [basePlayer, setBasePlayer] = useState<Player | undefined>();

  const { recents, addRecent } = useIndexedDbRecents();

  const userScripts = useCurrentLayoutSelector(userScriptsSelector);
  const globalVariables = useCurrentLayoutSelector(globalVariablesSelector);
  const isLayoutLoading = useCurrentLayoutSelector(isLayoutLoadingSelector);

  const topicAliasPlayer = useMemo(() => {
    if (!basePlayer) {
      return undefined;
    }

    return new TopicAliasingPlayer(basePlayer);
  }, [basePlayer]);

  // Update the alias functions when they change. We do not need to re-render the player manager
  // since nothing in the local state has changed.
  const extensionCatalogContext = useContext(ExtensionCatalogContext);
  const loaders = useSyncExternalStore(
    extensionCatalogContext?.subscribe ?? subscribeEmpty,
    () => extensionCatalogContext?.getState().dataLoaders,
  );
  const registrations = useSyncExternalStore(
    extensionCatalogContext?.subscribe ?? subscribeEmpty,
    () => extensionCatalogContext?.getState().recordedSources,
  );
  const playerSources = useMemo(
    () =>
      withRecordedSources(withDataLoaders(props.playerSources, loaders ?? []), registrations ?? []),
    [props.playerSources, loaders, registrations],
  );
  useEffect(() => {
    // Stable empty alias functions if we don't have any
    const emptyAliasFunctions: Immutable<TopicAliasFunctions> = [];

    // We only want to set alias functions on the player when the functions have changed
    let topicAliasFunctions =
      extensionCatalogContext?.getState().installedTopicAliasFunctions ?? emptyAliasFunctions;
    topicAliasPlayer?.setAliasFunctions(topicAliasFunctions);

    return extensionCatalogContext?.subscribe((state) => {
      if (topicAliasFunctions !== state.installedTopicAliasFunctions) {
        topicAliasFunctions = state.installedTopicAliasFunctions ?? emptyAliasFunctions;
        topicAliasPlayer?.setAliasFunctions(topicAliasFunctions);
      }
    });
  }, [extensionCatalogContext, topicAliasPlayer]);

  const globalVariablesRef = useLatest(globalVariables);

  const player = useMemo(() => {
    if (!topicAliasPlayer) {
      return undefined;
    }

    const userScriptPlayer = new UserScriptPlayer(
      topicAliasPlayer,
      userScriptActions,
      perfRegistry,
    );
    userScriptPlayer.setGlobalVariables(globalVariablesRef.current);

    return userScriptPlayer;
  }, [globalVariablesRef, topicAliasPlayer, userScriptActions, perfRegistry]);

  // During layout switches, selectedLayout.data is briefly undefined (loading: true)
  useLayoutEffect(() => {
    // which causes userScripts to become {}. Don't forward that transient empty state
    // to the player — it would tear down registrations and kill active batch iterators.
    if (isLayoutLoading) {
      return;
    }

    player?.setUserScripts(userScripts).catch((error: unknown) => {
      log.error(error);
    });
  }, [player, userScripts, isLayoutLoading]);

  const { enqueueSnackbar } = useSnackbar();

  const [selectedSource, setSelectedSource] = useState<IDataSourceFactory | undefined>();

  // A refresh may rebuild all factories. Only revoke a session if its own registration changed.
  useLayoutEffect(() => {
    if (selectedSource?.ephemeral === true && !playerSources.includes(selectedSource)) {
      setBasePlayer(undefined);
      setSelectedSource(undefined);
    }
  }, [playerSources, selectedSource]);

  const [timelineSession, setTimelineSession] = useState<{
    sourceId: string;
    file: File;
    settings: TimelineSettings;
  }>();
  const latestSourceSelection = useRef(0);
  const selectSource = useCallback(
    async (sourceId: string, args?: DataSourceArgs) => {
      const selection = ++latestSourceSelection.current;
      setTimelineSession(undefined);
      log.debug(`Select Source: ${sourceId}`);

      const matchesSource = (source: IDataSourceFactory) =>
        source.id === sourceId || source.legacyIds?.includes(sourceId) === true;
      let foundSource = playerSources.find(matchesSource);
      // Deep links can select an extension source before the initial catalog refresh finishes.
      // Join the refresh and resolve against the latest registrations, not the render snapshot.
      if (
        !foundSource &&
        extensionCatalogContext &&
        extensionCatalogContext.getState().installedExtensions == undefined
      ) {
        try {
          await extensionCatalogContext.getState().refreshAllExtensions();
        } catch (error) {
          log.error(error);
        }
        if (!isMounted() || selection !== latestSourceSelection.current) {
          return;
        }
        const catalog = extensionCatalogContext.getState();
        foundSource = withRecordedSources(
          withDataLoaders(props.playerSources, catalog.dataLoaders ?? []),
          catalog.recordedSources ?? [],
        ).find(matchesSource);
      }
      if (!foundSource) {
        enqueueSnackbar(`Unknown data source: ${sourceId}`, { variant: "warning" });
        return;
      }

      metricsCollector.setProperty("player", sourceId);

      setSelectedSource(foundSource);

      // Sample sources don't need args or prompts to initialize
      if (foundSource.type === "sample") {
        const newPlayer = foundSource.initialize({
          metricsCollector,
        });

        setBasePlayer(newPlayer);
        return;
      }

      if (!args) {
        enqueueSnackbar("Unable to initialize player: no args", { variant: "error" });
        setSelectedSource(undefined);
        return;
      }

      try {
        switch (args.type) {
          case "connection": {
            const newPlayer = foundSource.initialize({
              metricsCollector,
              params: args.params,
              fromUrl: args.fromUrl,
              sourceMetadata: args.sourceMetadata,
            });
            setBasePlayer(newPlayer);

            if (foundSource.ephemeral !== true && args.params?.url) {
              addRecent({
                type: "connection",
                sourceId: foundSource.id,
                title: args.params.url,
                label: foundSource.displayName,
                extra: args.params,
              });
            }

            return;
          }
          case "file": {
            const handles = args.handles;
            const files = args.files;

            // files we can try loading immediately
            // We do not add these to recents entries because putting File in indexedb results in
            // the entire file being stored in the database.
            if (files) {
              let file = files[0];
              const fileList: File[] = [];

              for (const curFile of files) {
                file ??= curFile;
                fileList.push(curFile);
              }
              const multiFile = foundSource.supportsMultiFile === true && fileList.length > 1;

              const newPlayer = foundSource.initialize({
                file: multiFile ? undefined : file,
                files: multiFile ? fileList : undefined,
                metricsCollector,
                params: args.params,
              });

              setBasePlayer(newPlayer);
              if (foundSource.supportsTimeline === true && fileList.length === 1 && file) {
                const axis = args.params?.timeAxis;
                setTimelineSession({
                  sourceId: foundSource.id,
                  file,
                  settings: {
                    axis: axis === "measured" || axis === "published" ? axis : "recorded",
                    rules: args.params?.timestampRules ?? "",
                  },
                });
              }
              return;
            } else if (handles) {
              for (const handle of handles) {
                const permission = await handle.queryPermission({ mode: "read" });
                if (!isMounted() || selection !== latestSourceSelection.current) {
                  return;
                }

                if (permission !== "granted") {
                  const newPerm = await handle.requestPermission({ mode: "read" });
                  if (newPerm !== "granted") {
                    throw new Error(`Permission denied: ${handle.name}`);
                  }
                }
              }
              const filesHandled = await Promise.all(handles.map(async (f) => await f.getFile()));
              if (!isMounted() || selection !== latestSourceSelection.current) {
                return;
              }

              const newPlayer = foundSource.initialize({
                files: filesHandled,
                params: args.params,
                metricsCollector,
              });

              setBasePlayer(newPlayer);
              if (foundSource.supportsTimeline === true && filesHandled.length === 1) {
                const axis = args.params?.timeAxis;
                setTimelineSession({
                  sourceId: foundSource.id,
                  file: filesHandled[0]!,
                  settings: {
                    axis: axis === "measured" || axis === "published" ? axis : "recorded",
                    rules: args.params?.timestampRules ?? "",
                  },
                });
              }
              addRecent({
                type: "file",
                title: mergeMultipleFileNames(handles.map((h) => h.name)),
                sourceId: foundSource.id,
                handles,
              });

              return;
            }
          }
        }

        enqueueSnackbar("Unable to initialize player", { variant: "error" });
      } catch (error) {
        enqueueSnackbar((error as Error).message, { variant: "error" });
      }
    },
    [
      playerSources,
      props.playerSources,
      extensionCatalogContext,
      metricsCollector,
      enqueueSnackbar,
      isMounted,
      addRecent,
    ],
  );

  const { t } = useTranslation("workspace");
  const openViewer = props.workbench?.openViewer;
  const receiveViewer = props.workbench?.receiveViewer;
  const enterLocalFileViewer = props.workbench?.enterLocalFileViewer;
  const nativeRecents =
    props.workbench?.listNativeRecents != undefined || props.workbench?.desktopViewer === true;
  const openSource = useCallback(
    async (sourceId: string, args?: DataSourceArgs) => {
      if (args?.type === "file" && enterLocalFileViewer) {
        enterLocalFileViewer();
        await selectSource(sourceId, args);
        return;
      }
      if (!openViewer || (args?.type === "connection" && args.fromUrl === true)) {
        await selectSource(sourceId, args);
        return;
      }
      const request = { sourceId, args };
      const launch = async () => {
        await openViewer(request);
        if (!nativeRecents && args?.type === "file" && args.handles?.length) {
          addRecent({
            type: "file",
            sourceId,
            title: mergeMultipleFileNames(args.handles.map((handle) => handle.name)),
            handles: args.handles,
          });
        }
      };
      try {
        await launch();
      } catch (error) {
        if (error instanceof ViewerPopupBlockedError) {
          enqueueSnackbar(t("viewerPopupBlocked"), {
            variant: "warning",
            action: (
              <Button
                color="inherit"
                onClick={() => {
                  void launch().catch(() => {
                    enqueueSnackbar(t("viewerOpenFailed"), { variant: "error" });
                  });
                }}
              >
                {t("retryViewer")}
              </Button>
            ),
          });
        } else {
          enqueueSnackbar(t("viewerOpenFailed"), { variant: "error" });
        }
      }
    },
    [addRecent, enqueueSnackbar, enterLocalFileViewer, nativeRecents, openViewer, selectSource, t],
  );

  const selectSourceRef = useLatest(selectSource);
  const receivedViewer = useRef(false);
  useEffect(() => {
    if (!receiveViewer) {
      return;
    }
    let active = true;
    void receiveViewer()
      .then((request) => {
        if (active && request && !receivedViewer.current) {
          receivedViewer.current = true;
          void selectSourceRef.current(request.sourceId, request.args);
        }
      })
      .catch(() => {
        if (active) {
          enqueueSnackbar(t("viewerOpenFailed"), { variant: "error" });
        }
      });
    return () => {
      active = false;
    };
  }, [receiveViewer, selectSourceRef, enqueueSnackbar, t]);

  // Select a recent entry by id
  // necessary to pull out callback creation to avoid capturing the initial player in closure context
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const selectRecent = useCallback(
    createSelectRecentCallback(recents, openSource, enqueueSnackbar),
    [recents, enqueueSnackbar, openSource],
  );

  // Make a RecentSources array for the PlayerSelectionContext
  const recentSources = useMemo(() => {
    return recents.map((item) => {
      return { id: item.id, title: item.title, label: item.label };
    });
  }, [recents]);

  const value: PlayerSelection = {
    selectSource: openSource,
    selectSourceInCurrentPage: selectSource,
    selectRecent,
    selectedSource,
    availableSources: playerSources,
    recentSources,
    timeline:
      timelineSession && basePlayer?.seekByTopic
        ? {
            settings: timelineSession.settings,
            apply: (settings) => {
              void selectSource(timelineSession.sourceId, {
                type: "file",
                files: [timelineSession.file],
                params: {
                  timeAxis: settings.axis,
                  timestampRules: settings.rules,
                },
              });
            },
            seekByTopic: basePlayer.seekByTopic.bind(basePlayer),
          }
        : undefined,
  };

  return (
    <>
      <PlayerSelectionContext.Provider value={value}>
        <MessagePipelineProvider player={player}>{children}</MessagePipelineProvider>
      </PlayerSelectionContext.Provider>
    </>
  );
}

/**
 * This was moved out of the PlayerManager function due to a memory leak occurring in memoized state of Start.tsx
 * that was retaining old player instances. Having this callback be defined within the PlayerManager makes it store the
 * player at instantiation within the closure context. That callback is then stored in the memoized state with its closure context.
 * The callback is updated when the player changes but part of the `Start.tsx` holds onto the formerly memoized state for an
 * unknown reason.
 * To make this function safe from storing old closure contexts in old memoized state in components where it
 * is used, it has been moved out of the PlayerManager function.
 */
function createSelectRecentCallback(
  recents: RecentRecord[],
  selectSource: (sourceId: string, dataSourceArgs: DataSourceArgs) => Promise<void>,
  enqueueSnackbar: ReturnType<typeof useSnackbar>["enqueueSnackbar"],
) {
  return (recentId: string) => {
    // find the recent from the list and initialize
    const foundRecent = recents.find((value) => value.id === recentId);
    if (!foundRecent) {
      enqueueSnackbar(`Failed to restore recent: ${recentId}`, { variant: "error" });
      return;
    }

    switch (foundRecent.type) {
      case "connection": {
        void selectSource(foundRecent.sourceId, {
          type: "connection",
          params: foundRecent.extra,
        });
        break;
      }
      case "file": {
        void selectSource(foundRecent.sourceId, {
          type: "file",
          handles: foundRecent.handles,
        });
      }
    }
  };
}

function subscribeEmpty() {
  return () => undefined;
}
