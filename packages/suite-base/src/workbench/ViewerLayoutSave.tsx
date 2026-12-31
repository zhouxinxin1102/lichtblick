// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Box, Button } from "@mui/material";
import { useSnackbar } from "notistack";
import { useTranslation } from "react-i18next";
import {
  useCurrentLayoutActions,
  useCurrentLayoutSelector,
} from "@lichtblick/suite-base/context/CurrentLayoutContext";
import { useLayoutManager } from "@lichtblick/suite-base/context/LayoutManagerContext";
import { usePrompt } from "@lichtblick/suite-base/hooks/usePrompt";

export function ViewerLayoutSave(): React.JSX.Element {
  const { t } = useTranslation("workspace");
  const layoutManager = useLayoutManager();
  const { getCurrentLayoutState } = useCurrentLayoutActions();
  const selected = useCurrentLayoutSelector((state) => state.selectedLayout != undefined);
  const [prompt, modal] = usePrompt();
  const { enqueueSnackbar } = useSnackbar();

  async function save() {
    const name = await prompt({
      title: t("saveLayoutCopy"),
      initialValue: getCurrentLayoutState().selectedLayout?.name,
    });
    const data = getCurrentLayoutState().selectedLayout?.data;
    if (name?.trim() && data) {
      await layoutManager.saveNewLayout({ name: name.trim(), data, permission: "CREATOR_WRITE" });
      enqueueSnackbar(t("layoutCopySaved"), { variant: "success" });
    }
  }

  return (
    <Box
      sx={{ display: "flex", justifyContent: "flex-end", borderBottom: 1, borderColor: "divider" }}
    >
      <Button
        size="small"
        disabled={!selected}
        onClick={() =>
          void save().catch(() => enqueueSnackbar(t("layoutCopyFailed"), { variant: "error" }))
        }
      >
        {t("saveLayoutCopy")}
      </Button>
      {modal}
    </Box>
  );
}
