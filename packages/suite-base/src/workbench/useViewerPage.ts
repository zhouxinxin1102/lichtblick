// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { useEffect, useState } from "react";

import { isViewerPage } from "./routes";
import type { WorkbenchOptions } from "./types";

export function useViewerPage(
  workbench: WorkbenchOptions | undefined,
  deepLinks?: readonly string[],
): boolean {
  const [viewerPage, setViewerPage] = useState(
    () => !workbench || isViewerPage(new URL(window.location.href), deepLinks),
  );
  const canEnterLocalFileViewer = workbench?.enterLocalFileViewer != undefined;
  useEffect(() => {
    if (!canEnterLocalFileViewer) {
      return;
    }
    const enterViewer = () => {
      if (window.location.hash === "#/viewer") {
        setViewerPage(true);
      }
    };
    window.addEventListener("hashchange", enterViewer);
    enterViewer();
    return () => window.removeEventListener("hashchange", enterViewer);
  }, [canEnterLocalFileViewer]);
  return viewerPage;
}
