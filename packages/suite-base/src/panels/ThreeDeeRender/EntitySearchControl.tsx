// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Search20Regular } from "@fluentui/react-icons";
import {
  Button,
  IconButton,
  List,
  ListItemButton,
  ListItemText,
  Paper,
  Popper,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { makeStyles } from "tss-react/mui";

import type { EntitySearch } from "./EntitySearch";

const useStyles = makeStyles()((theme) => ({
  trigger: { pointerEvents: "auto", aspectRatio: "1/1" },
  popper: { zIndex: theme.zIndex.tooltip },
  panel: { width: 290, maxWidth: "75vw", padding: theme.spacing(1.5) },
  results: { maxHeight: "min(35vh, 240px)", overflowY: "auto" },
  row: { width: "100%" },
  rowText: { overflowWrap: "anywhere" },
}));

export function EntitySearchControl({ search }: { search: EntitySearch }): React.JSX.Element {
  const { classes } = useStyles();
  const button = useRef<HTMLButtonElement>(ReactNull);
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [field, setField] = useState("");
  const [values, setValues] = useState("");
  const { fields, matches, highlighted } = useSyncExternalStore(
    search.subscribe,
    search.getSnapshot,
  );
  const effectiveField = field === "" ? (fields[0] ?? "") : field;
  const fieldOptions = field && !fields.includes(field) ? [...fields, field] : fields;

  useEffect(() => {
    search.setQuery(open ? { field: effectiveField, values } : undefined);
  }, [search, open, effectiveField, values]);

  const selectedIds = new Set(highlighted.map(({ identity }) => identity));
  const resultIds = new Set(matches.map(({ identity }) => identity));
  const rows = [...matches, ...highlighted.filter(({ identity }) => !resultIds.has(identity))];

  return (
    <>
      <Tooltip placement="left" title="Search scene entities">
        <IconButton
          ref={button}
          aria-label="Search scene entities"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          size="small"
          color={highlighted.length > 0 ? "info" : "inherit"}
          className={classes.trigger}
          onClick={() => {
            setOpen(!open);
          }}
        >
          <Search20Regular />
        </IconButton>
      </Tooltip>
      <Popper
        open={open}
        anchorEl={button.current}
        placement="left-start"
        className={classes.popper}
      >
        <Paper
          component="section"
          id={panelId}
          aria-label="Scene entity search"
          elevation={4}
          className={classes.panel}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Escape") {
              setOpen(false);
              button.current?.focus();
            }
          }}
        >
          <Stack spacing={1}>
            {fieldOptions.length === 0 ? (
              <Typography variant="body2">
                No searchable business IDs in the current scene.
              </Typography>
            ) : (
              <>
                <TextField
                  select
                  slotProps={{ select: { native: true } }}
                  size="small"
                  label="Business ID field"
                  value={effectiveField}
                  onChange={(event) => {
                    setField(event.target.value);
                  }}
                >
                  {fieldOptions.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </TextField>
                <TextField
                  multiline
                  minRows={2}
                  maxRows={4}
                  size="small"
                  label="IDs, one per line"
                  value={values}
                  onChange={(event) => {
                    setValues(event.target.value);
                  }}
                />
              </>
            )}
            {values !== "" && fieldOptions.length > 0 && matches.length === 0 && (
              <Typography variant="body2">No matching entities.</Typography>
            )}
            {rows.length > 0 && (
              <List dense disablePadding className={classes.results}>
                {rows.map((hit) => (
                  <ListItemButton
                    key={hit.identity}
                    component="button"
                    className={classes.row}
                    selected={selectedIds.has(hit.identity)}
                    aria-pressed={selectedIds.has(hit.identity)}
                    onClick={() => {
                      search.toggle(hit);
                    }}
                  >
                    <ListItemText
                      primary={`${hit.field}: ${hit.values.join(", ")}`}
                      secondary={`${hit.topic} · ${hit.entityId}`}
                      className={classes.rowText}
                    />
                  </ListItemButton>
                ))}
              </List>
            )}
            <Button
              size="small"
              disabled={highlighted.length === 0}
              onClick={() => {
                search.clearHighlights();
              }}
            >
              Clear highlights
            </Button>
          </Stack>
        </Paper>
      </Popper>
    </>
  );
}
