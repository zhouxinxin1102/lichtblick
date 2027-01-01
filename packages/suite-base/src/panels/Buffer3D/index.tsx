// SPDX-FileCopyrightText: Copyright (C) 2023-2027 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { useCallback, useMemo } from "react";

import { useCrash } from "@lichtblick/hooks";
import { CaptureErrorBoundary } from "@lichtblick/suite-base/components/CaptureErrorBoundary";
import Panel from "@lichtblick/suite-base/components/Panel";
import {
  BuiltinPanelExtensionContext,
  PanelExtensionAdapter,
} from "@lichtblick/suite-base/components/PanelExtensionAdapter";
import { createSyncRoot } from "@lichtblick/suite-base/panels/createSyncRoot";
import { SaveConfig } from "@lichtblick/suite-base/types/panels";

import Buffer3DPanel from "./Buffer3DPanel";
import { BUFFER_3D_DEFAULT_CONFIG, BUFFER_3D_PANEL_TYPE } from "./constants";
import type { Buffer3DConfig } from "./types";

type Props = {
  config: Buffer3DConfig;
  saveConfig: SaveConfig<Buffer3DConfig>;
};

function Buffer3DPanelAdapter(props: Props): React.JSX.Element {
  const crash = useCrash();
  const initPanel = useCallback(
    (context: BuiltinPanelExtensionContext) =>
      createSyncRoot(
        <CaptureErrorBoundary onError={crash}>
          <Buffer3DPanel context={context} />
        </CaptureErrorBoundary>,
        context.panelElement,
      ),
    [crash],
  );

  const config = useMemo(() => props.config as unknown as Record<string, unknown>, [props.config]);
  const saveConfig = useMemo(
    () => props.saveConfig as unknown as SaveConfig<Record<string, unknown>>,
    [props.saveConfig],
  );

  return (
    <PanelExtensionAdapter
      allowMultipleSubscribers
      config={config}
      saveConfig={saveConfig}
      initPanel={initPanel}
      highestSupportedDatesetVersion={undefined}
    />
  );
}

export default Panel(
  Object.assign(Buffer3DPanelAdapter, {
    panelType: BUFFER_3D_PANEL_TYPE,
    defaultConfig: BUFFER_3D_DEFAULT_CONFIG,
  }),
);
