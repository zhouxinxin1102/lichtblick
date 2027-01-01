// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Button, Menu, MenuItem } from "@mui/material";
import { useState } from "react";

import type { IDataSourceFactory } from "../context/PlayerSelectionContext";

export function FileSourceChoice({
  sources,
  onSelect,
  onCancel,
}: {
  sources: readonly IDataSourceFactory[];
  onSelect: (source: IDataSourceFactory) => void;
  onCancel: () => void;
}): React.JSX.Element {
  const [anchor, setAnchor] = useState<HTMLElement | undefined>();
  return (
    <>
      <Button color="inherit" size="small" onClick={(event) => setAnchor(event.currentTarget)}>
        Open as…
      </Button>
      <Button color="inherit" size="small" onClick={onCancel}>
        Cancel
      </Button>
      <Menu anchorEl={anchor} open={anchor != undefined} onClose={() => setAnchor(undefined)}>
        {sources.map((source) => (
          <MenuItem
            key={source.id}
            onClick={() => {
              setAnchor(undefined);
              onSelect(source);
            }}
          >
            {source.displayName}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
