// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Typography } from "@mui/material";
import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";

import SettingsTreeEditor from "@lichtblick/suite-base/components/SettingsTreeEditor";
import Stack from "@lichtblick/suite-base/components/Stack";
import {
  LayoutState,
  useCurrentLayoutActions,
  useCurrentLayoutSelector,
} from "@lichtblick/suite-base/context/CurrentLayoutContext";
import { usePanelStateStore } from "@lichtblick/suite-base/context/PanelStateContext";
import { getPanelTypeFromId } from "@lichtblick/suite-base/util/layout";

import { applyVisibility, mergedLayers, panelLayers } from "./bindings";

const selectVisibility = (state: LayoutState) =>
  state.selectedLayout?.data?.semanticLayerVisibility;

function useLayerPanels() {
  return usePanelStateStore(
    useShallow(({ settingsTrees }) =>
      Object.values(settingsTrees)
        .map(panelLayers)
        .filter((panel) => panel != undefined),
    ),
  );
}

// Keep newly mounted and newly supported layers in sync even with the sidebar closed.
export function SemanticLayerSync(): React.JSX.Element | undefined {
  const panels = useLayerPanels();
  const visibility = useCurrentLayoutSelector(selectVisibility);
  useEffect(() => {
    if (visibility) {
      for (const panel of panels) {
        applyVisibility(panel, visibility);
      }
    }
  }, [panels, visibility]);
  return undefined;
}

export default function SemanticLayersSidebar(): React.JSX.Element {
  const { t } = useTranslation("threeDee");
  const panels = useLayerPanels();
  const hasPanel = usePanelStateStore(({ settingsTrees }) =>
    Object.keys(settingsTrees).some(
      (id) =>
        settingsTrees[id] != undefined &&
        ["3D", "3DDeck", "Buffer3D", "Image"].includes(getPanelTypeFromId(id)),
    ),
  );
  const visibility = useCurrentLayoutSelector(selectVisibility);
  const { setSemanticLayerVisibility } = useCurrentLayoutActions();
  const settings = useMemo(
    () => mergedLayers(panels, visibility, setSemanticLayerVisibility, t("semanticLayers")),
    [panels, visibility, setSemanticLayerVisibility, t],
  );
  return (
    <Stack gap={1} padding={1}>
      {settings.nodes.semanticLayers?.children == undefined ? (
        <Typography variant="body2">
          {hasPanel ? t("noSemanticLayers") : t("noLayerPanel")}
        </Typography>
      ) : (
        <SettingsTreeEditor variant="semantic-layers" settings={settings} />
      )}
    </Stack>
  );
}
