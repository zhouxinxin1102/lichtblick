// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { makeStyles } from "tss-react/mui";

export const useStyles = makeStyles()((theme) => ({
  root: {
    position: "relative",
    width: "100%",
    height: "100%",
    overflow: "hidden",
    userSelect: "none",
    backgroundColor: theme.palette.background.default,
  },
  canvas: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    display: "block",
  },
  topLeftOverlay: {
    position: "absolute",
    top: theme.spacing(1),
    left: theme.spacing(1),
    zIndex: 10,
    display: "flex",
    flexDirection: "column",
    gap: theme.spacing(1),
    maxWidth: 420,
    pointerEvents: "none",
  },
  warningCard: {
    pointerEvents: "auto",
    backgroundColor: theme.palette.warning.dark,
    color: theme.palette.warning.contrastText,
    padding: theme.spacing(0.75, 1.25),
    borderRadius: theme.shape.borderRadius,
    fontSize: "0.75rem",
    lineHeight: 1.4,
    boxShadow: theme.shadows[3],
  },
  statsCard: {
    pointerEvents: "auto",
    backgroundColor: "rgba(18, 20, 28, 0.86)",
    color: "#e6edf3",
    padding: theme.spacing(1, 1.25),
    borderRadius: theme.shape.borderRadius,
    fontFamily: "monospace",
    fontSize: "0.72rem",
    lineHeight: 1.45,
    boxShadow: theme.shadows[3],
    border: "1px solid rgba(255, 255, 255, 0.12)",
  },
  inspectorCard: {
    position: "absolute",
    top: theme.spacing(1),
    right: theme.spacing(1),
    zIndex: 10,
    width: 340,
    maxHeight: "calc(100% - 16px)",
    overflowY: "auto",
    backgroundColor: theme.palette.background.paper,
    color: theme.palette.text.primary,
    padding: theme.spacing(1.25),
    borderRadius: theme.shape.borderRadius,
    boxShadow: theme.shadows[6],
    border: `1px solid ${theme.palette.divider}`,
    userSelect: "text",
  },
  inspectorHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: theme.spacing(0.75),
  },
  metaRow: {
    display: "flex",
    justifyContent: "space-between",
    gap: theme.spacing(1),
    fontSize: "0.75rem",
    padding: theme.spacing(0.2, 0),
  },
  rawDetailsBox: {
    marginTop: theme.spacing(1),
    paddingTop: theme.spacing(1),
    borderTop: `1px solid ${theme.palette.divider}`,
    maxHeight: 280,
    overflowY: "auto",
    fontSize: "0.75rem",
  },
  cameraControls: {
    position: "absolute",
    bottom: theme.spacing(1),
    right: theme.spacing(1),
    zIndex: 10,
    display: "flex",
    gap: theme.spacing(0.5),
  },
  copyButton: {
    color: "#8cc8ff",
    minWidth: 0,
    padding: "0 4px",
    fontSize: "0.7rem",
  },
}));
