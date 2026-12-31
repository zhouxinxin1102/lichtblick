// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import type { DataSourceArgs } from "@lichtblick/suite-base/context/PlayerSelectionContext";

export type ViewerRequest = {
  sourceId: string;
  args?: DataSourceArgs;
};

export type WorkbenchOptions = {
  openViewer: (request: ViewerRequest) => Promise<void>;
  receiveViewer?: () => Promise<ViewerRequest | undefined>;
  // Desktop supplies its native tab strip only to the host page.
  tabBar?: React.JSX.Element;
  desktopViewer?: boolean;
};
