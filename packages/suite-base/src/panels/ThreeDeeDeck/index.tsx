// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { ContextType, useContext, useMemo } from "react";

import { useCrash } from "@lichtblick/hooks";
import { CaptureErrorBoundary } from "@lichtblick/suite-base/components/CaptureErrorBoundary";
import {
  ForwardAnalyticsContextProvider,
  useForwardAnalytics,
} from "@lichtblick/suite-base/components/ForwardAnalyticsContextProvider";
import { ContextInternal as MessagePipelineStoreContext } from "@lichtblick/suite-base/components/MessagePipeline";
import Panel from "@lichtblick/suite-base/components/Panel";
import {
  BuiltinPanelExtensionContext,
  PanelExtensionAdapter,
} from "@lichtblick/suite-base/components/PanelExtensionAdapter";
import { createSyncRoot } from "@lichtblick/suite-base/panels/createSyncRoot";
import { SaveConfig } from "@lichtblick/suite-base/types/panels";

import { ThreeDeeDeck } from "./ThreeDeeDeck";
import { DEFAULT_DECK_PANEL_CONFIG } from "./types";

function initPanel(
  pipelineStore: ContextType<typeof MessagePipelineStoreContext>,
  crash: ReturnType<typeof useCrash>,
  forwardedAnalytics: ReturnType<typeof useForwardAnalytics>,
  context: BuiltinPanelExtensionContext,
) {
  return createSyncRoot(
    <CaptureErrorBoundary onError={crash}>
      <MessagePipelineStoreContext.Provider value={pipelineStore}>
        <ForwardAnalyticsContextProvider forwardedAnalytics={forwardedAnalytics}>
          <ThreeDeeDeck context={context} />
        </ForwardAnalyticsContextProvider>
      </MessagePipelineStoreContext.Provider>
    </CaptureErrorBoundary>,
    context.panelElement,
  );
}

type Props = {
  config: Record<string, unknown>;
  saveConfig: SaveConfig<Record<string, unknown>>;
};

function ThreeDeeDeckAdapter(props: Props) {
  const crash = useCrash();
  const pipelineStore = useContext(MessagePipelineStoreContext);
  const forwardedAnalytics = useForwardAnalytics();

  const boundInitPanel = useMemo(
    () => initPanel.bind(undefined, pipelineStore, crash, forwardedAnalytics),
    [pipelineStore, crash, forwardedAnalytics],
  );

  return (
    <PanelExtensionAdapter
      config={props.config}
      highestSupportedConfigVersion={1}
      saveConfig={props.saveConfig}
      initPanel={boundInitPanel}
    />
  );
}

export default Panel(
  Object.assign(ThreeDeeDeckAdapter, {
    panelType: "3DDeck",
    defaultConfig: DEFAULT_DECK_PANEL_CONFIG,
  }),
);
