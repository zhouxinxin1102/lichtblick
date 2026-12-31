// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Box, Button, IconButton } from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { AppBarContainer } from "@lichtblick/suite-base/components/AppBar/AppBarContainer";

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
  const [state, setState] = useState<WorkbenchTabsState>({ activeId: 0, tabs: [] });
  useEffect(() => {
    const unsubscribe = bridge.onTabsChanged(setState);
    void bridge.getTabs().then(setState).catch(console.error);
    return unsubscribe;
  }, [bridge]);
  return (
    <AppBarContainer leftInset={leftInset} onDoubleClick={onDoubleClick}>
      <Box sx={{ display: "flex", flex: 1, overflow: "auto", alignItems: "center", gap: 0.5 }}>
        <Button
          sx={{ WebkitAppRegion: "no-drag", flexShrink: 0 }}
          color="inherit"
          variant={state.activeId === 0 ? "outlined" : "text"}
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
              alignItems: "center",
              WebkitAppRegion: "no-drag",
            }}
          >
            <Button
              color="inherit"
              variant={state.activeId === tab.id ? "outlined" : "text"}
              onClick={() => void bridge.activateTab(tab.id)}
            >
              {tab.title}
            </Button>
            <IconButton
              color="inherit"
              size="small"
              aria-label={`Close ${tab.title}`}
              onClick={() => void bridge.closeTab(tab.id)}
            >
              <CloseIcon fontSize="small" />
            </IconButton>
          </Box>
        ))}
      </Box>
    </AppBarContainer>
  );
}
