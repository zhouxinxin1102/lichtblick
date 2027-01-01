// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/
// This file incorporates work covered by the following copyright and
// permission notice:
//
//   Copyright 2018-2021 Cruise LLC
//
//   This source code is licensed under the Apache License, Version 2.0,
//   found at http://www.apache.org/licenses/LICENSE-2.0
//   You may not use this file except in compliance with the License.

import { Link, Typography } from "@mui/material";
import { useSnackbar } from "notistack";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";

import Logger from "@lichtblick/log";
import { AppSetting } from "@lichtblick/suite-base/AppSetting";
import { useStyles } from "@lichtblick/suite-base/Workspace.style";
import McapBundleAPI from "@lichtblick/suite-base/api/mcapBundle/McapBundleAPI";
import AccountSettings from "@lichtblick/suite-base/components/AccountSettingsSidebar/AccountSettings";
import { AlertsList } from "@lichtblick/suite-base/components/AlertList/AlertsList";
import { AppBar } from "@lichtblick/suite-base/components/AppBar";
import {
  DataSourceDialog,
  DataSourceDialogItem,
} from "@lichtblick/suite-base/components/DataSourceDialog";
import DataSourceSidebar from "@lichtblick/suite-base/components/DataSourceSidebar/DataSourceSidebar";
import DocumentDropListener from "@lichtblick/suite-base/components/DocumentDropListener";
import { EventsList } from "@lichtblick/suite-base/components/EventsList";
import ExtensionsSettings from "@lichtblick/suite-base/components/ExtensionsSettings";
import KeyListener from "@lichtblick/suite-base/components/KeyListener";
import LayoutBrowser from "@lichtblick/suite-base/components/LayoutBrowser";
import {
  MessagePipelineContext,
  useMessagePipeline,
  useMessagePipelineGetter,
} from "@lichtblick/suite-base/components/MessagePipeline";
import { PanelCatalog } from "@lichtblick/suite-base/components/PanelCatalog";
import PanelLayout from "@lichtblick/suite-base/components/PanelLayout";
import PanelSettings from "@lichtblick/suite-base/components/PanelSettings";
import PlaybackControls from "@lichtblick/suite-base/components/PlaybackControls";
import RemountOnValueChange from "@lichtblick/suite-base/components/RemountOnValueChange";
import SemanticLayersSidebar, {
  SemanticLayerSync,
} from "@lichtblick/suite-base/components/SemanticLayersSidebar";
import { SidebarContent } from "@lichtblick/suite-base/components/SidebarContent";
import Sidebars from "@lichtblick/suite-base/components/Sidebars";
import { SidebarItem } from "@lichtblick/suite-base/components/Sidebars/types";
import Stack from "@lichtblick/suite-base/components/Stack";
import {
  StudioLogsSettings,
  StudioLogsSettingsSidebar,
} from "@lichtblick/suite-base/components/StudioLogsSettings";
import { SyncAdapters } from "@lichtblick/suite-base/components/SyncAdapters";
import { TopicList } from "@lichtblick/suite-base/components/TopicList";
import VariablesList from "@lichtblick/suite-base/components/VariablesList";
import { WorkspaceDialogs } from "@lichtblick/suite-base/components/WorkspaceDialogs";
import { AllowedFileExtensions } from "@lichtblick/suite-base/constants/allowedFileExtensions";
import { useAppContext } from "@lichtblick/suite-base/context/AppContext";
import {
  LayoutState,
  useCurrentLayoutSelector,
} from "@lichtblick/suite-base/context/CurrentLayoutContext";
import {
  useCurrentUser,
  useCurrentUserType,
} from "@lichtblick/suite-base/context/CurrentUserContext";
import { EventsStore, useEvents } from "@lichtblick/suite-base/context/EventsContext";
import { useLayoutManager } from "@lichtblick/suite-base/context/LayoutManagerContext";
import { usePlayerSelection } from "@lichtblick/suite-base/context/PlayerSelectionContext";
import {
  LeftSidebarItemKey,
  RightSidebarItemKey,
  SidebarItemKey,
  SidebarItemKeys,
  WorkspaceContextStore,
  useWorkspaceStore,
} from "@lichtblick/suite-base/context/Workspace/WorkspaceContext";
import { useAppConfigurationValue } from "@lichtblick/suite-base/hooks";
import useAddPanel from "@lichtblick/suite-base/hooks/useAddPanel";
import useAlertCount from "@lichtblick/suite-base/hooks/useAlertCount";
import { useDefaultWebLaunchPreference } from "@lichtblick/suite-base/hooks/useDefaultWebLaunchPreference";
import useElectronFilesToOpen from "@lichtblick/suite-base/hooks/useElectronFilesToOpen";
import { useHandleFiles } from "@lichtblick/suite-base/hooks/useHandleFiles";
import { useLayoutTransfer } from "@lichtblick/suite-base/hooks/useLayoutTransfer";
import useSeekTimeFromCLI from "@lichtblick/suite-base/hooks/useSeekTimeFromCLI";
import { useStructureItemsStoreManager } from "@lichtblick/suite-base/panels/Plot/hooks/useStructureItemsStoreManager";
import { PlayerPresence } from "@lichtblick/suite-base/players/types";
import { PanelStateContextProvider } from "@lichtblick/suite-base/providers/PanelStateContextProvider";
import WorkspaceContextProvider from "@lichtblick/suite-base/providers/WorkspaceContextProvider";
import ICONS from "@lichtblick/suite-base/theme/icons";
import { InjectedSidebarItem, Namespace, WorkspaceProps } from "@lichtblick/suite-base/types";
import { parseAppURLState } from "@lichtblick/suite-base/util/appURLState";
import useBroadcast from "@lichtblick/suite-base/util/broadcast/useBroadcast";
import isDesktopApp from "@lichtblick/suite-base/util/isDesktopApp";

import { useWorkspaceActions } from "./context/Workspace/useWorkspaceActions";
import { useViewerPage } from "./workbench/useViewerPage";
import { WorkbenchConsole } from "./workbench/WorkbenchConsole";
import { ViewerLayoutSave } from "./workbench/ViewerLayoutSave";
import { severityToBadgeColor } from "./utils";

const log = Logger.getLogger(__filename);

const selectedLayoutIdSelector = (state: LayoutState) => state.selectedLayout?.id;

function isInjectedSidebarItem(
  item: [string, { iconName?: string; title: string }],
): item is InjectedSidebarItem {
  return (
    SidebarItemKeys.some((itemKey) => itemKey === item[0]) &&
    item[1].iconName != undefined &&
    Object.keys(ICONS).includes(item[1].iconName)
  );
}

const selectPlayerPresence = ({ playerState }: MessagePipelineContext) => playerState.presence;
const selectPlayerIsPresent = ({ playerState }: MessagePipelineContext) =>
  playerState.presence !== PlayerPresence.NOT_PRESENT;
const selectIsPlaying = (ctx: MessagePipelineContext) =>
  ctx.playerState.activeData?.isPlaying === true;
const selectPause = (ctx: MessagePipelineContext) => ctx.pausePlayback;
const selectPlay = (ctx: MessagePipelineContext) => ctx.startPlayback;
const selectSeek = (ctx: MessagePipelineContext) => ctx.seekPlayback;
const selectPlayUntil = (ctx: MessagePipelineContext) => ctx.playUntil;
const selectPlayerId = (ctx: MessagePipelineContext) => ctx.playerState.playerId;
const selectEventsSupported = (store: EventsStore) => store.eventsSupported;
const selectSelectEvent = (store: EventsStore) => store.selectEvent;

const selectWorkspaceDataSourceDialog = (store: WorkspaceContextStore) => store.dialogs.dataSource;
const selectWorkspaceLeftSidebarItem = (store: WorkspaceContextStore) => store.sidebars.left.item;
const selectWorkspaceLeftSidebarOpen = (store: WorkspaceContextStore) => store.sidebars.left.open;
const selectWorkspaceLeftSidebarSize = (store: WorkspaceContextStore) => store.sidebars.left.size;
const selectWorkspaceRightSidebarItem = (store: WorkspaceContextStore) => store.sidebars.right.item;
const selectWorkspaceRightSidebarOpen = (store: WorkspaceContextStore) => store.sidebars.right.open;
const selectWorkspaceRightSidebarSize = (store: WorkspaceContextStore) => store.sidebars.right.size;

function WorkspaceContent(props: WorkspaceProps & { viewerPage: boolean }): React.JSX.Element {
  const { t } = useTranslation("workspace");
  const { PerformanceSidebarComponent } = useAppContext();
  const { classes } = useStyles();
  const containerRef = useRef<HTMLDivElement>(ReactNull);
  const { availableSources, selectSource, selectSourceInCurrentPage } = usePlayerSelection();
  const playerPresence = useMessagePipeline(selectPlayerPresence);
  const { alertCount, highestSeverity } = useAlertCount();

  const dataSourceDialog = useWorkspaceStore(selectWorkspaceDataSourceDialog);
  const leftSidebarItem = useWorkspaceStore(selectWorkspaceLeftSidebarItem);
  const leftSidebarOpen = useWorkspaceStore(selectWorkspaceLeftSidebarOpen);
  const leftSidebarSize = useWorkspaceStore(selectWorkspaceLeftSidebarSize);
  const rightSidebarItem = useWorkspaceStore(selectWorkspaceRightSidebarItem);
  const rightSidebarOpen = useWorkspaceStore(selectWorkspaceRightSidebarOpen);
  const rightSidebarSize = useWorkspaceStore(selectWorkspaceRightSidebarSize);
  const { AppBarComponent = AppBar } = props;

  const play = useMessagePipeline(selectPlay);
  const playUntil = useMessagePipeline(selectPlayUntil);
  const pause = useMessagePipeline(selectPause);
  const seek = useMessagePipeline(selectSeek);
  const isPlaying = useMessagePipeline(selectIsPlaying);
  const getMessagePipeline = useMessagePipelineGetter();
  const getTimeInfo = useCallback(
    () => getMessagePipeline().playerState.activeData ?? {},
    [getMessagePipeline],
  );

  const layoutManager = useLayoutManager();
  const { parseAndInstallLayout } = useLayoutTransfer();

  const { enqueueSnackbar } = useSnackbar();
  const { dialogActions, sidebarActions } = useWorkspaceActions();
  const { handleFiles } = useHandleFiles({
    availableSources,
    selectSource,
    isPlaying,
    playerEvents: { play, pause },
  });

  // Initial native file injection belongs to this Viewer; later file requests open new tabs.
  const initialFileSourceId = props.workbench?.initialFileSourceId;
  const consumedNativeStartup = useRef(false);
  const lastNativeFileList = useRef<FileList | undefined>();
  const handleFilesRef = useRef(handleFiles);
  const directSelectRef = useRef(selectSourceInCurrentPage);
  useLayoutEffect(() => {
    handleFilesRef.current = handleFiles;
    directSelectRef.current = selectSourceInCurrentPage;
  }, [handleFiles, selectSourceInCurrentPage]);

  // file types we support for drag/drop
  const allowedDropExtensions = useMemo(() => {
    const extensions: string[] = [AllowedFileExtensions.FOXE, AllowedFileExtensions.JSON];
    for (const source of availableSources) {
      if (source.type === "file" && source.supportedFileTypes) {
        extensions.push(...source.supportedFileTypes);
      }
    }
    return extensions;
  }, [availableSources]);

  const allowContentProbe = availableSources.some(
    (source) => source.type === "file" && source.probeFile != undefined,
  );

  // We use playerId to detect when a player changes for RemountOnValueChange below
  // see comment below above the RemountOnValueChange component
  const playerId = useMessagePipeline(selectPlayerId);

  const currentUserType = useCurrentUserType();

  useDefaultWebLaunchPreference();

  useStructureItemsStoreManager();

  const [enableDebugMode = false] = useAppConfigurationValue<boolean>(AppSetting.SHOW_DEBUG_PANELS);

  const { currentUser, signIn } = useCurrentUser();

  const supportsAccountSettings = signIn != undefined;

  const [enableStudioLogsSidebar = false] = useAppConfigurationValue<boolean>(
    AppSetting.SHOW_DEBUG_PANELS,
  );

  // Since we can't toggle the title bar on an electron window, keep the setting at its initial
  // value until the app is reloaded/relaunched.
  const [currentEnableNewTopNav = true] = useAppConfigurationValue<boolean>(
    AppSetting.ENABLE_NEW_TOPNAV,
  );

  const [initialEnableNewTopNav] = useState(currentEnableNewTopNav);
  const enableNewTopNav = isDesktopApp() ? initialEnableNewTopNav : currentEnableNewTopNav;

  const { sidebarItems: appContextSidebarItems } = useAppContext();

  // When a player is activated, hide the open dialog.
  useLayoutEffect(() => {
    if (
      playerPresence === PlayerPresence.PRESENT ||
      playerPresence === PlayerPresence.INITIALIZING
    ) {
      dialogActions.dataSource.close();
    }
  }, [dialogActions.dataSource, playerPresence]);

  useEffect(() => {
    // Focus on page load to enable keyboard interaction.
    if (containerRef.current) {
      containerRef.current.focus();
    }
  }, []);

  // files the main thread told us to open
  const filesToOpen = useElectronFilesToOpen();

  useEffect(() => {
    if (filesToOpen && filesToOpen.length > 0 && lastNativeFileList.current !== filesToOpen) {
      lastNativeFileList.current = filesToOpen;
      const files = Array.from(filesToOpen);
      if (!consumedNativeStartup.current && initialFileSourceId && directSelectRef.current) {
        consumedNativeStartup.current = true;
        directSelectRef.current(initialFileSourceId, { type: "file", files });
      } else {
        void handleFilesRef.current(files);
      }
    }
  }, [filesToOpen, initialFileSourceId]);

  const dropHandler = useCallback(
    async ({
      files,
      handles,
      namespace = "local",
    }: {
      files?: File[];
      handles?: FileSystemFileHandle[];
      namespace?: Namespace;
    }) => {
      const filesArray: File[] = [];

      if (handles && handles.length > 0) {
        filesArray.push(
          ...(await Promise.all(handles.map(async (handle) => await handle.getFile()))),
        );
      } else if (files?.length != undefined) {
        filesArray.push(...files);
      }

      void handleFiles(filesArray, namespace);
    },
    [handleFiles],
  );

  // Since the _component_ field of a sidebar item entry is a component and accepts no additional
  // props we need to wrap our DataSourceSidebar component to connect the open data source action to
  // open the data source dialog.
  const DataSourceSidebarItem = useMemo(() => {
    return function DataSourceSidebarItemImpl() {
      return <DataSourceSidebar disableToolbar={enableNewTopNav} />;
    };
  }, [enableNewTopNav]);

  const PanelSettingsSidebar = useMemo(() => {
    return function PanelSettingsSidebarImpl() {
      return <PanelSettings disableToolbar />;
    };
  }, []);

  const { layoutBrowser: AppContextLayoutBrowser } = useAppContext();

  const [sidebarItems, sidebarBottomItems] = useMemo(() => {
    const topItems = new Map<SidebarItemKey, SidebarItem>([
      [
        "connection",
        {
          iconName: "DatabaseSettings",
          title: t("dataSource"),
          component: DataSourceSidebarItem,
          badge:
            alertCount > 0
              ? { count: alertCount, color: severityToBadgeColor(highestSeverity) }
              : undefined,
        },
      ],
    ]);

    if (!enableNewTopNav) {
      topItems.set("layouts", {
        iconName: "FiveTileGrid",
        title: t("layouts"),
        component: AppContextLayoutBrowser ?? LayoutBrowser,
      });
      topItems.set("add-panel", {
        iconName: "RectangularClipping",
        title: t("addPanel"),
        component: AddPanel,
      });
    }
    topItems.set("panel-settings", {
      iconName: "PanelSettings",
      title: t("panelSettings"),
      component: PanelSettings,
    });
    if (!enableNewTopNav) {
      topItems.set("variables", {
        iconName: "Variable2",
        title: t("variables"),
        component: VariablesList,
      });
      topItems.set("extensions", {
        iconName: "AddIn",
        title: t("extensions"),
        component: ExtensionsSidebar,
      });
    }
    if (enableStudioLogsSidebar) {
      topItems.set("logs-settings", {
        iconName: "BacklogList",
        title: t("studioLogsSettings"),
        component: StudioLogsSettingsSidebar,
      });
    }

    const bottomItems = new Map<SidebarItemKey, SidebarItem>([]);

    if (!enableNewTopNav) {
      if (supportsAccountSettings) {
        bottomItems.set("account", {
          iconName: currentUser != undefined ? "BlockheadFilled" : "Blockhead",
          title:
            currentUser != undefined ? t("signedInAs", { email: currentUser.email }) : t("account"),
          component: AccountSettings,
        });
      }

      for (const item of appContextSidebarItems ?? []) {
        if (isInjectedSidebarItem(item)) {
          bottomItems.set(item[0], item[1]);
        }
      }

      bottomItems.set("app-settings", {
        iconName: "Settings",
        title: t("settings"),
      });
    }

    return [topItems, bottomItems];
  }, [
    DataSourceSidebarItem,
    alertCount,
    highestSeverity,
    enableNewTopNav,
    enableStudioLogsSidebar,
    AppContextLayoutBrowser,
    supportsAccountSettings,
    currentUser,
    appContextSidebarItems,
    t,
  ]);

  const eventsSupported = useEvents(selectEventsSupported);
  const showEventsTab = currentUserType !== "unauthenticated" && eventsSupported;

  const { t: tLayers } = useTranslation("threeDee");
  const leftSidebarItems = useMemo(() => {
    const items = new Map<LeftSidebarItemKey, SidebarItem>([
      ["panel-settings", { title: t("panel"), component: PanelSettingsSidebar }],
      ["semantic-layers", { title: tLayers("semanticLayers"), component: SemanticLayersSidebar }],
      ["topics", { title: t("topics"), component: TopicList }],
      [
        "alerts",
        {
          title: t("alerts"),
          component: AlertsList,
          badge:
            alertCount > 0
              ? { count: alertCount, color: severityToBadgeColor(highestSeverity) }
              : undefined,
        },
      ],
      ["layouts", { title: t("layouts"), component: LayoutBrowser }],
    ]);
    return items;
  }, [PanelSettingsSidebar, alertCount, highestSeverity, t, tLayers]);

  const rightSidebarItems = useMemo(() => {
    const items = new Map<RightSidebarItemKey, SidebarItem>([
      [
        "variables",
        {
          title: t("variables"),
          component: VariablesList,
        },
      ],
    ]);
    if (enableDebugMode) {
      if (PerformanceSidebarComponent) {
        items.set("performance", {
          title: t("performance"),
          component: PerformanceSidebarComponent,
        });
      }
      items.set("logs-settings", {
        title: t("studioLogs"),
        component: StudioLogsSettings,
      });
    }
    if (showEventsTab) {
      items.set("events", {
        title: t("events"),
        component: EventsList,
      });
    }
    return items;
  }, [enableDebugMode, showEventsTab, PerformanceSidebarComponent, t]);

  const keyboardEventHasModifier = (event: KeyboardEvent) =>
    navigator.userAgent.includes("Mac") ? event.metaKey : event.ctrlKey;

  function AddPanel() {
    const addPanel = useAddPanel();
    const { openLayoutBrowser } = useWorkspaceActions();
    const selectedLayoutId = useCurrentLayoutSelector(selectedLayoutIdSelector);
    const { t: tAddPanel } = useTranslation("addPanel");

    return (
      <SidebarContent disablePadding={selectedLayoutId != undefined} title={tAddPanel("addPanel")}>
        {selectedLayoutId == undefined ? (
          <Typography color="text.secondary">
            <Trans
              t={tAddPanel}
              i18nKey="noLayoutSelected"
              components={{
                selectLayoutLink: <Link onClick={openLayoutBrowser} />,
              }}
            />
          </Typography>
        ) : (
          <PanelCatalog mode="list" onPanelSelect={addPanel} />
        )}
      </SidebarContent>
    );
  }

  function ExtensionsSidebar() {
    return (
      <SidebarContent title="Extensions" disablePadding>
        <ExtensionsSettings />
      </SidebarContent>
    );
  }

  const keyDownHandlers = useMemo(() => {
    return {
      "[": () => {
        sidebarActions.left.setOpen((oldValue) => !oldValue);
      },
      "]": () => {
        sidebarActions.right.setOpen((oldValue) => !oldValue);
      },
      o: (ev: KeyboardEvent) => {
        if (!keyboardEventHasModifier(ev)) {
          return;
        }
        ev.preventDefault();
        if (ev.shiftKey) {
          dialogActions.dataSource.open("connection");
          return;
        }
        void dialogActions.openFile.open().catch((err: unknown) => {
          console.error(err);
        });
      },
    };
  }, [dialogActions.dataSource, dialogActions.openFile, sidebarActions.left, sidebarActions.right]);

  const targetUrlState = useMemo(() => {
    const deepLinks = props.deepLinks ?? [];
    return deepLinks[0] ? parseAppURLState(new URL(deepLinks[0])) : undefined;
  }, [props.deepLinks]);

  const [unappliedSourceArgs, setUnappliedSourceArgs] = useState<
    | {
        ds: string | undefined;
        dsParams: Record<string, string> | undefined;
        sourceMetadata?: Record<string, unknown>[];
        layoutUrl?: string;
      }
    | undefined
  >(
    targetUrlState && !targetUrlState.mcapBundleId
      ? {
          ds: targetUrlState.ds,
          dsParams: targetUrlState.dsParams,
          layoutUrl: targetUrlState.layoutUrl,
        }
      : undefined,
  );

  // Resolve MCAP bundle URLs when mcapBundleId is present.
  useEffect(() => {
    const mcapBundleId = targetUrlState?.mcapBundleId;
    if (!mcapBundleId) {
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;

    void (async () => {
      try {
        const mcaps = await McapBundleAPI.getMcapBundle(mcapBundleId, signal);
        if (mcaps.length === 0) {
          enqueueSnackbar("Session contains no data sources", { variant: "error" });
          return;
        }

        const urls = mcaps.map((mcap) => mcap.url);
        setUnappliedSourceArgs({
          ds: "remote-file",
          dsParams: { url: urls.join(",") },
          sourceMetadata: mcaps.map((mcap) => mcap.metadata),
        });
      } catch (error) {
        if (signal.aborted) {
          return;
        }
        log.error("Failed to fetch session MCAP URLs:", error);
        enqueueSnackbar("Failed to load session data sources", { variant: "error" });
      }
    })();

    return () => {
      controller.abort();
    };
  }, [targetUrlState?.mcapBundleId, enqueueSnackbar]);

  const selectEvent = useEvents(selectSelectEvent);

  const fetchLayoutFromUrl = useCallback(
    async (layoutUrl: string) => {
      if (layoutUrl === "") {
        return;
      }

      // Validate URL protocol - only http/https are allowed for security
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(layoutUrl);
      } catch {
        enqueueSnackbar("Invalid layout URL", { variant: "error" });
        return;
      }

      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        enqueueSnackbar("Layout URL must use http or https protocol", { variant: "error" });
        return;
      }

      // Use origin+pathname for logging/naming to avoid leaking credentials from query params
      const safeUrlLabel = `${parsedUrl.origin}${parsedUrl.pathname}`;

      try {
        const response = await fetch(layoutUrl);
        if (!response.ok) {
          log.error(`Failed to fetch layout: ${safeUrlLabel} (status ${response.status})`);
          enqueueSnackbar(`Failed to load layout (HTTP ${response.status})`, { variant: "error" });
          return;
        }

        // Derive filename from sanitized pathname (no credentials in name)
        const rawFilename = parsedUrl.pathname.split("/").pop();
        const filename =
          rawFilename != undefined && rawFilename !== "" ? rawFilename : "layout.json";
        const dotIndex = filename.lastIndexOf(".");
        const layoutName = dotIndex > 0 ? filename.slice(0, dotIndex) : filename;

        // Find existing layouts with the same name before saving (safe deduplication)
        const existingLayouts = await layoutManager.getLayouts();
        const matchingLayouts = existingLayouts.filter((layout) => layout.name === layoutName);

        // Delegate JSON parsing, saving, and selection to parseAndInstallLayout
        const text = await response.text();
        const file = new File([text], filename, { type: "application/json" });
        const newLayout = await parseAndInstallLayout(file, "local");

        // Only delete old layouts after successful save to avoid data loss
        if (newLayout) {
          for (const layout of matchingLayouts) {
            await layoutManager.deleteLayout({ id: layout.id });
          }
        }
      } catch (error) {
        log.error(`Could not load layout from ${safeUrlLabel}`, error);
        enqueueSnackbar("Failed to load layout from URL", { variant: "error" });
      }
    },
    [layoutManager, parseAndInstallLayout, enqueueSnackbar],
  );

  // Load data source from URL.
  useEffect(() => {
    if (!unappliedSourceArgs) {
      return;
    }

    let shouldUpdate = false;

    // Apply any available data source args
    if (unappliedSourceArgs.ds) {
      log.debug("Initialising source from url");
      selectSource(unappliedSourceArgs.ds, {
        type: "connection",
        params: unappliedSourceArgs.dsParams,
        fromUrl: true,
        sourceMetadata: unappliedSourceArgs.sourceMetadata,
      });
      selectEvent(unappliedSourceArgs.dsParams?.eventId);
      shouldUpdate = true;
    }
    // Apply any available layout URL
    if (unappliedSourceArgs.layoutUrl) {
      fetchLayoutFromUrl(unappliedSourceArgs.layoutUrl).catch((error: unknown) => {
        log.error("Failed to fetch layout from URL", error);
      });
      shouldUpdate = true;
    }
    if (shouldUpdate) {
      setUnappliedSourceArgs({ ds: undefined, dsParams: undefined, layoutUrl: undefined });
    }
  }, [fetchLayoutFromUrl, selectEvent, selectSource, unappliedSourceArgs, setUnappliedSourceArgs]);

  const [unappliedTime, setUnappliedTime] = useState(
    targetUrlState ? { time: targetUrlState.time } : undefined,
  );
  // Seek to time in URL.
  useEffect(() => {
    if (unappliedTime?.time == undefined || !seek) {
      return;
    }

    // Wait until player is ready before we try to seek.
    if (playerPresence !== PlayerPresence.PRESENT) {
      return;
    }

    log.debug(`Seeking to url time:`, unappliedTime.time);
    seek(unappliedTime.time);
    setUnappliedTime({ time: undefined });
  }, [playerPresence, seek, unappliedTime]);

  useSeekTimeFromCLI();

  const appBar = useMemo(
    () => (
      <AppBarComponent
        hideProfile={props.workbench?.desktopViewer === true}
        leftInset={props.appBarLeftInset}
        onDoubleClick={props.onAppBarDoubleClick}
        showCustomWindowControls={props.showCustomWindowControls}
        isMaximized={props.isMaximized}
        initialZoomFactor={props.initialZoomFactor}
        onMinimizeWindow={props.onMinimizeWindow}
        onMaximizeWindow={props.onMaximizeWindow}
        onUnmaximizeWindow={props.onUnmaximizeWindow}
        onCloseWindow={props.onCloseWindow}
      />
    ),
    [
      AppBarComponent,
      props.appBarLeftInset,
      props.workbench?.desktopViewer,
      props.isMaximized,
      props.initialZoomFactor,
      props.onAppBarDoubleClick,
      props.onCloseWindow,
      props.onMaximizeWindow,
      props.onMinimizeWindow,
      props.onUnmaximizeWindow,
      props.showCustomWindowControls,
    ],
  );

  useBroadcast({
    play,
    pause,
    seek,
    playUntil,
  });

  if (!props.viewerPage) {
    return (
      <PanelStateContextProvider>
        {dataSourceDialog.open && <DataSourceDialog />}
        <DocumentDropListener
          onDrop={dropHandler}
          allowedExtensions={allowedDropExtensions}
          allowContentProbe={allowContentProbe}
        />
        <KeyListener global keyDownHandlers={keyDownHandlers} />
        <div className={classes.container} ref={containerRef} tabIndex={0}>
          {props.workbench?.tabBar ?? appBar}
          <WorkbenchConsole workbench={props.workbench} />
        </div>
        <WorkspaceDialogs />
      </PanelStateContextProvider>
    );
  }

  return (
    <PanelStateContextProvider>
      {dataSourceDialog.open && <DataSourceDialog />}
      <DocumentDropListener
        onDrop={dropHandler}
        allowedExtensions={allowedDropExtensions}
        allowContentProbe={allowContentProbe}
      />
      <SyncAdapters isolatedLayout={props.workbench != undefined} />
      <SemanticLayerSync />
      <KeyListener global keyDownHandlers={keyDownHandlers} />
      <div className={classes.container} ref={containerRef} tabIndex={0}>
        {appBar}
        {props.workbench && <ViewerLayoutSave />}
        <Sidebars
          selectedKey=""
          onSelectKey={() => {}}
          items={sidebarItems}
          leftItems={leftSidebarItems}
          bottomItems={sidebarBottomItems}
          selectedLeftKey={leftSidebarOpen ? leftSidebarItem : undefined}
          onSelectLeftKey={sidebarActions.left.selectItem}
          leftSidebarSize={leftSidebarSize}
          setLeftSidebarSize={sidebarActions.left.setSize}
          rightItems={rightSidebarItems}
          selectedRightKey={rightSidebarOpen ? rightSidebarItem : undefined}
          onSelectRightKey={sidebarActions.right.selectItem}
          rightSidebarSize={rightSidebarSize}
          setRightSidebarSize={sidebarActions.right.setSize}
        >
          {/* To ensure no stale player state remains, we unmount all panels when players change */}
          <RemountOnValueChange value={playerId}>
            <Stack data-testid="workspace-panels">
              <PanelLayout />
            </Stack>
          </RemountOnValueChange>
        </Sidebars>
        {play && pause && seek && (
          <div style={{ flexShrink: 0 }} data-testid="playback-controls">
            <PlaybackControls
              play={play}
              pause={pause}
              seek={seek}
              playUntil={playUntil}
              isPlaying={isPlaying}
              getTimeInfo={getTimeInfo}
            />
          </div>
        )}
      </div>
      <WorkspaceDialogs />
    </PanelStateContextProvider>
  );
}

export default function Workspace(props: WorkspaceProps): React.JSX.Element {
  const [showOpenDialogOnStartup = true] = useAppConfigurationValue<boolean>(
    AppSetting.SHOW_OPEN_DIALOG_ON_STARTUP,
  );

  const { workspaceStoreCreator } = useAppContext();

  const isPlayerPresent = useMessagePipeline(selectPlayerIsPresent);

  const viewerPage = useViewerPage(props.workbench, props.deepLinks);
  const initialItem: undefined | DataSourceDialogItem =
    isPlayerPresent || !showOpenDialogOnStartup || props.workbench != undefined
      ? undefined
      : "start";

  const initialState: Pick<WorkspaceContextStore, "dialogs"> = {
    dialogs: {
      dataSource: {
        activeDataSource: undefined,
        open: initialItem != undefined,
        item: initialItem,
      },
      preferences: {
        initialTab: undefined,
        open: false,
      },
    },
  };

  return (
    <WorkspaceContextProvider
      initialState={initialState}
      workspaceStoreCreator={workspaceStoreCreator}
      disablePersistenceForStorybook={props.disablePersistenceForStorybook}
    >
      <WorkspaceContent {...props} viewerPage={viewerPage} />
    </WorkspaceContextProvider>
  );
}
