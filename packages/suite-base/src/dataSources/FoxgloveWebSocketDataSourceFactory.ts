// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { t } from "i18next";

import {
  IDataSourceFactory,
  DataSourceFactoryInitializeArgs,
} from "@lichtblick/suite-base/context/PlayerSelectionContext";
import FoxgloveWebSocketPlayer from "@lichtblick/suite-base/players/FoxgloveWebSocketPlayer";
import { Player } from "@lichtblick/suite-base/players/types";

export default class FoxgloveWebSocketDataSourceFactory implements IDataSourceFactory {
  public id = "foxglove-websocket";
  public type: IDataSourceFactory["type"] = "connection";
  public displayName = "Foxglove WebSocket";
  public iconName: IDataSourceFactory["iconName"] = "Flow";
  // The factory contract exposes properties; keep translations current without recreating the source.
  // eslint-disable-next-line no-restricted-syntax
  public get description(): string {
    return t("openDialog:foxgloveDescription");
  }
  public docsLinks = [
    {
      label: "ROS 1",
      url: "https://lichtblick-suite.github.io/docs/docs/connecting-to-data/frameworks/ros1/",
    },
    {
      label: "ROS 2",
      url: "https://lichtblick-suite.github.io/docs/docs/connecting-to-data/frameworks/ros2",
    },
  ];

  // The factory contract exposes properties; keep translations current without recreating the source.
  // eslint-disable-next-line no-restricted-syntax
  public get formConfig(): NonNullable<IDataSourceFactory["formConfig"]> {
    return {
      fields: [
        {
          id: "url",
          label: t("openDialog:websocketUrl"),
          defaultValue: "ws://localhost:8765",
          validate: (newValue: string): Error | undefined => {
            try {
              const url = new URL(newValue);
              if (url.protocol !== "ws:" && url.protocol !== "wss:") {
                return new Error(t("openDialog:invalidProtocol", { protocol: url.protocol }));
              }
              return undefined;
            } catch (err: unknown) {
              console.error(err);
              return new Error(t("openDialog:invalidUrl"));
            }
          },
        },
      ],
    };
  }

  public initialize(args: DataSourceFactoryInitializeArgs): Player | undefined {
    const url = args.params?.url;
    if (!url) {
      return;
    }

    return new FoxgloveWebSocketPlayer({
      url,
      metricsCollector: args.metricsCollector,
      sourceId: this.id,
    });
  }
}
