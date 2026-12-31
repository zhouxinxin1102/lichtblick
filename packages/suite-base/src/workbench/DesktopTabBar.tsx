// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Avatar, Box, Button, IconButton } from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { AppBarContainer } from "@lichtblick/suite-base/components/AppBar/AppBarContainer";
import { SettingsMenu } from "@lichtblick/suite-base/components/AppBar/SettingsMenu";
import { WORKBENCH_TAB_BAR_HEIGHT } from "@lichtblick/suite-base/components/AppBar/constants";

type WorkbenchTabsState = { activeId: number; tabs: { id: number; title: string }[] };
type DesktopTabBridge = {
  getTabs: () => Promise<WorkbenchTabsState>;
  activateTab: (id: number) => Promise<void>;
  closeTab: (id: number) => Promise<void>;
  onTabsChanged: (listener: (state: WorkbenchTabsState) => void) => () => void;
};

export function DesktopTabBar({
  bridge,
  leftInset,
  onDoubleClick,
}: {
  bridge: DesktopTabBridge;
  leftInset?: number;
  onDoubleClick: () => void;
}): React.JSX.Element {
  const { t } = useTranslation("workspace");
  const { t: appBar } = useTranslation("appBar");
  const [profileAnchor, setProfileAnchor] = useState<HTMLElement>();
  const [state, setState] = useState<WorkbenchTabsState>({ activeId: 0, tabs: [] });
  useEffect(() => {
    const unsubscribe = bridge.onTabsChanged(setState);
    void bridge.getTabs().then(setState).catch(console.error);
    return unsubscribe;
  }, [bridge]);
  return (
    <AppBarContainer
      height={WORKBENCH_TAB_BAR_HEIGHT}
      leftInset={leftInset}
      onDoubleClick={onDoubleClick}
    >
      <Box sx={{ display: "flex", flex: 1, minWidth: 0, alignItems: "center", gap: 0.5, px: 0.5 }}>
        <Box
          sx={{
            display: "flex",
            flex: 1,
            minWidth: 0,
            overflowX: "auto",
            scrollbarWidth: "none",
            alignItems: "center",
            gap: 0.5,
          }}
        >
          <Button
            size="small"
            sx={{ WebkitAppRegion: "no-drag", flexShrink: 0, minWidth: 0, height: 26, px: 1 }}
            color="inherit"
            aria-pressed={state.activeId === 0}
            variant={state.activeId === 0 ? "contained" : "text"}
            onClick={() => void bridge.activateTab(0)}
          >
            {t("console")}
          </Button>
          {state.tabs.map((tab) => (
            <Box
              key={tab.id}
              sx={{
                display: "flex",
                flexShrink: 0,
                maxWidth: 160,
                height: 26,
                alignItems: "center",
                borderRadius: 1,
                bgcolor: state.activeId === tab.id ? "action.selected" : "transparent",
                WebkitAppRegion: "no-drag",
              }}
            >
              <Button
                size="small"
                color="inherit"
                title={tab.title}
                aria-pressed={state.activeId === tab.id}
                sx={{
                  minWidth: 0,
                  px: 0.75,
                  height: 26,
                  justifyContent: "flex-start",
                  textTransform: "none",
                }}
                onClick={() => void bridge.activateTab(tab.id)}
              >
                <Box
                  component="span"
                  sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                >
                  {tab.title}
                </Box>
              </Button>
              <IconButton
                color="inherit"
                size="small"
                sx={{ flexShrink: 0, p: 0.25 }}
                aria-label={`Close ${tab.title}`}
                onClick={() => void bridge.closeTab(tab.id)}
              >
                <CloseIcon sx={{ fontSize: 14 }} />
              </IconButton>
            </Box>
          ))}
        </Box>
        <IconButton
          color="inherit"
          size="small"
          sx={{ WebkitAppRegion: "no-drag", flexShrink: 0, p: 0.25 }}
          title={appBar("profile")}
          aria-label={appBar("userProfileMenu")}
          aria-haspopup="true"
          aria-expanded={profileAnchor != undefined}
          data-testid="user-button"
          onClick={(event) => {
            const anchor = event.currentTarget;
            // Host dialogs cannot overlay a native WebContentsView. Reveal the console
            // before opening the global menu; the Viewer stays alive in its own tab.
            void bridge
              .activateTab(0)
              .then(() => setProfileAnchor(anchor))
              .catch(console.error);
          }}
        >
          <Avatar variant="rounded" sx={{ width: 23, height: 23 }} />
        </IconButton>
        <SettingsMenu
          anchorEl={profileAnchor}
          open={profileAnchor != undefined}
          handleClose={() => setProfileAnchor(undefined)}
        />
      </Box>
    </AppBarContainer>
  );
}
