// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Box, Button, List, ListItemButton, ListItemText, Typography } from "@mui/material";
import { useEffect, useState } from "react";
import { useSnackbar } from "notistack";
import { useTranslation } from "react-i18next";

import LayoutBrowser from "@lichtblick/suite-base/components/LayoutBrowser";
import LocalFiles from "@lichtblick/suite-base/components/LocalFiles";
import { LichtblickLogo } from "@lichtblick/suite-base/components/LichtblickLogo";
import { APP_BRANDING } from "@lichtblick/suite-base/constants/branding";
import LichtblickLogoText from "@lichtblick/suite-base/components/LichtblickLogoText";
import { usePlayerSelection } from "@lichtblick/suite-base/context/PlayerSelectionContext";
import { useWorkspaceActions } from "@lichtblick/suite-base/context/Workspace/useWorkspaceActions";
import { desktopMedia } from "@lichtblick/suite-base/desktopMedia";

import { consoleHash, consoleSection, ConsoleSection } from "./routes";
import type { NativeRecent, WorkbenchOptions } from "./types";

export function WorkbenchConsole({
  workbench,
}: {
  workbench?: WorkbenchOptions;
}): React.JSX.Element {
  const { t } = useTranslation("workspace");
  const { t: open } = useTranslation("openDialog");
  const { t: appBar } = useTranslation("appBar");
  const { recentSources, selectRecent, availableSources, selectSource } = usePlayerSelection();
  const { dialogActions } = useWorkspaceActions();
  const { enqueueSnackbar } = useSnackbar();
  const [nativeRecents, setNativeRecents] = useState<NativeRecent[]>([]);
  const listNativeRecents = workbench?.listNativeRecents;
  const subscribeNativeRecents = workbench?.subscribeNativeRecents;
  useEffect(() => {
    if (!listNativeRecents) {
      return;
    }
    let active = true;
    const refresh = () => {
      void listNativeRecents()
        .then((items) => {
          if (active) {
            setNativeRecents(items);
          }
        })
        .catch(console.error);
    };
    refresh();
    window.addEventListener("focus", refresh);
    const unsubscribe = subscribeNativeRecents?.(refresh);
    return () => {
      active = false;
      unsubscribe?.();
      window.removeEventListener("focus", refresh);
    };
  }, [listNativeRecents, subscribeNativeRecents]);
  const [section, setSection] = useState(() => consoleSection(window.location.hash));

  useEffect(() => {
    const update = () => setSection(consoleSection(window.location.hash));
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);

  const links: { section: ConsoleSection; label: string }[] = [
    { section: "home", label: t("console") },
    { section: "recent", label: open("recentDataSources") },
    { section: "layouts", label: t("layouts") },
    ...(desktopMedia ? [{ section: "files" as const, label: appBar("localFiles") }] : []),
    { section: "connections", label: open("openConnection") },
  ];
  const currentSection = section === "files" && !desktopMedia ? "home" : section;
  const recents = (
    <List disablePadding>
      {recentSources.length === 0 && nativeRecents.length === 0 && (
        <Typography color="text.secondary">{t("noRecentSources")}</Typography>
      )}
      {nativeRecents.map((recent) => (
        <ListItemButton
          key={recent.id}
          onClick={() => {
            void workbench
              ?.openNativeRecent?.(recent.id)
              .catch(() => enqueueSnackbar(t("viewerOpenFailed"), { variant: "error" }));
          }}
        >
          <ListItemText primary={recent.title} />
        </ListItemButton>
      ))}
      {recentSources.map((recent) => (
        <ListItemButton key={recent.id} onClick={() => selectRecent(recent.id)}>
          <ListItemText primary={recent.title} secondary={recent.label} />
        </ListItemButton>
      ))}
    </List>
  );

  return (
    <Box sx={{ display: "flex", flex: 1, minHeight: 0, overflow: "hidden" }}>
      <Box
        component="nav"
        sx={{
          width: 220,
          flexShrink: 0,
          borderRight: 1,
          borderColor: "divider",
          display: "flex",
          flexDirection: "column",
          p: 2,
        }}
      >
        {APP_BRANDING.logoUrl && !APP_BRANDING.wordmarkUrl ? (
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
            <LichtblickLogo color="primary" sx={{ width: 32, height: 32 }} />
            <Typography variant="subtitle1" noWrap>
              {APP_BRANDING.name}
            </Typography>
          </Box>
        ) : (
          <LichtblickLogoText color="primary" sx={{ width: 140, height: 32 }} />
        )}
        <List sx={{ flex: 1, mt: 2 }}>
          {links.map((link) => (
            <ListItemButton
              key={link.section}
              component="a"
              href={consoleHash(link.section)}
              selected={currentSection === link.section}
            >
              <ListItemText primary={link.label} />
            </ListItemButton>
          ))}
        </List>
        <Button onClick={() => dialogActions.preferences.open()}>{t("settings")}</Button>
      </Box>
      <Box component="main" sx={{ flex: 1, minWidth: 0, overflow: "auto", p: 3 }}>
        <Typography variant="h4" sx={{ mb: 3 }}>
          {links.find((link) => link.section === currentSection)?.label}
        </Typography>
        {currentSection === "layouts" ? (
          <LayoutBrowser />
        ) : currentSection === "files" ? (
          <LocalFiles />
        ) : currentSection === "recent" ? (
          recents
        ) : (
          <>
            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 2, mb: 4 }}>
              {currentSection === "home" && (
                <Button
                  variant="contained"
                  onClick={() => {
                    void dialogActions.openFile.open().catch(console.error);
                  }}
                >
                  {open("openLocalFiles")}
                </Button>
              )}
              <Button
                variant="outlined"
                onClick={() => dialogActions.dataSource.open("connection")}
              >
                {open("openConnection")}
              </Button>
              {currentSection === "home" &&
                availableSources
                  .filter(
                    (source) =>
                      source.type === "sample" && !source.hidden && !source.disabledReason,
                  )
                  .map((source) => (
                    <Button key={source.id} onClick={() => selectSource(source.id)}>
                      {source.displayName}
                    </Button>
                  ))}
            </Box>
            {currentSection === "home" && (
              <>
                <Typography variant="h5" sx={{ mb: 1 }}>
                  {open("recentDataSources")}
                </Typography>
                {recents}
              </>
            )}
          </>
        )}
      </Box>
    </Box>
  );
}
