// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { MenuItem, TextField, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";

import SettingsTreeEditor from "@lichtblick/suite-base/components/SettingsTreeEditor";
import Stack from "@lichtblick/suite-base/components/Stack";
import {
  useCurrentLayoutSelector,
  useSelectedPanels,
} from "@lichtblick/suite-base/context/CurrentLayoutContext";
import { usePanelStateStore } from "@lichtblick/suite-base/context/PanelStateContext";
import { PANEL_TITLE_CONFIG_KEY, getPanelTypeFromId } from "@lichtblick/suite-base/util/layout";

export default function SemanticLayersSidebar(): React.JSX.Element {
  const { t } = useTranslation("threeDee");
  const { selectedPanelIds, setSelectedPanelIds } = useSelectedPanels();
  // Unmounted panels leave an undefined entry in the settings store.
  const ids = usePanelStateStore(
    useShallow(({ settingsTrees }) =>
      Object.keys(settingsTrees).filter((id) => {
        const type = getPanelTypeFromId(id);
        return (type === "3D" || type === "Image") && settingsTrees[id] != undefined;
      }),
    ),
  );
  const configs = useCurrentLayoutSelector((state) => state.selectedLayout?.data?.configById);
  const selected = selectedPanelIds.length === 1 ? selectedPanelIds[0] : undefined;
  const target = ids.length === 1 ? ids[0] : ids.find((id) => id === selected);
  const tree = usePanelStateStore((state) =>
    target == undefined ? undefined : state.settingsTrees[target],
  );
  const layers = tree?.nodes.semanticLayers;

  return (
    <Stack gap={1} padding={1}>
      {ids.length > 1 && (
        <TextField
          select
          size="small"
          label={t("selectLayerPanel")}
          value={target ?? ""}
          onChange={(event) => {
            setSelectedPanelIds([event.target.value]);
          }}
        >
          {ids.map((id, index) => {
            const title = configs?.[id]?.[PANEL_TITLE_CONFIG_KEY];
            return (
              <MenuItem key={id} value={id}>
                {index + 1}.{" "}
                {typeof title === "string" && title !== "" ? title : getPanelTypeFromId(id)}
              </MenuItem>
            );
          })}
        </TextField>
      )}
      {target == undefined ? (
        ids.length === 0 && <Typography variant="body2">{t("noLayerPanel")}</Typography>
      ) : tree == undefined || layers == undefined ? (
        <Typography variant="body2">{t("noSemanticLayers")}</Typography>
      ) : (
        <SettingsTreeEditor
          key={target}
          variant="semantic-layers"
          settings={{
            nodes: { semanticLayers: layers },
            actionHandler: tree.actionHandler,
            enableFilter: tree.enableFilter,
            focusedPath: tree.focusedPath?.[0] === "semanticLayers" ? tree.focusedPath : undefined,
          }}
        />
      )}
    </Stack>
  );
}
