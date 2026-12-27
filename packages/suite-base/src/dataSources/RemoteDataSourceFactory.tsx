// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import i18n, { t } from "i18next";
import path from "path";

import { AllowedFileExtensions } from "@lichtblick/suite-base/constants/allowedFileExtensions";
import {
  IDataSourceFactory,
  DataSourceFactoryInitializeArgs,
} from "@lichtblick/suite-base/context/PlayerSelectionContext";
import { IterablePlayer } from "@lichtblick/suite-base/players/IterablePlayer";
import { WorkerSerializedIterableSource } from "@lichtblick/suite-base/players/IterablePlayer/WorkerSerializedIterableSource";
import {
  MultiFileHydrationOverrides,
  addMultiFileHydrationOverrides,
} from "@lichtblick/suite-base/players/IterablePlayer/shared/multiFileHydrationOptions";
import { expandVideoSeekBackfill } from "@lichtblick/suite-base/players/IterablePlayer/videoSeekBackfill";
import { Player } from "@lichtblick/suite-base/players/types";

const initWorkers: Record<string, () => Worker> = {
  ".bag": () => {
    return new Worker(
      // foxglove-depcheck-used: babel-plugin-transform-import-meta
      new URL(
        "@lichtblick/suite-base/players/IterablePlayer/BagIterableSourceWorker.worker",
        import.meta.url,
      ),
    );
  },
  ".mcap": () => {
    return new Worker(
      // foxglove-depcheck-used: babel-plugin-transform-import-meta
      new URL(
        "@lichtblick/suite-base/players/IterablePlayer/Mcap/McapIterableSourceWorker.worker",
        import.meta.url,
      ),
    );
  },
};

const fileTypesAllowed: AllowedFileExtensions[] = [
  AllowedFileExtensions.BAG,
  AllowedFileExtensions.MCAP,
];

class RemoteDataSourceFactory implements IDataSourceFactory {
  private readonly multiFileHydrationOverrides?: MultiFileHydrationOverrides;

  public id = "remote-file";

  // The remote file feature use to be handled by two separate factories with these IDs.
  // We consolidated this into one factory that appears in the "connection" list and has a `url` field.
  //
  // To keep backwards compatability with deep-link urls that used these ids we provide them as legacy aliases
  public legacyIds = ["mcap-remote-file", "ros1-remote-bagfile"];

  public type: IDataSourceFactory["type"] = "connection";
  // The factory contract exposes properties; keep translations current without recreating the source.
  // eslint-disable-next-line no-restricted-syntax
  public get displayName(): string {
    return t("openDialog:remoteFile");
  }
  public iconName: IDataSourceFactory["iconName"] = "FileASPX";
  public supportedFileTypes = fileTypesAllowed;
  // The factory contract exposes properties; keep translations current without recreating the source.
  // eslint-disable-next-line no-restricted-syntax
  public get description(): string {
    return t("openDialog:remoteDescription");
  }
  public docsLinks = [
    {
      label: "ROS 1",
      url: "https://lichtblick-suite.github.io/docs/docs/connecting-to-data/frameworks/ros1/",
    },
    {
      label: "MCAP",
      url: "https://lichtblick-suite.github.io/docs/docs/connecting-to-data/frameworks/mcap/",
    },
  ];

  // The factory contract exposes properties; keep translations current without recreating the source.
  // eslint-disable-next-line no-restricted-syntax
  public get formConfig(): NonNullable<IDataSourceFactory["formConfig"]> {
    return {
      fields: [
        {
          id: "url",
          label: t("openDialog:remoteUrl"),
          placeholder: "https://example.com/file.bag",
          validate: (newValue: string): Error | undefined => {
            return this.#validateUrl(newValue);
          },
        },
      ],
    };
  }

  // The factory contract exposes properties; keep translations current without recreating the source.
  // eslint-disable-next-line no-restricted-syntax
  public get warning(): string {
    return t("openDialog:largeFileWarning");
  }

  // Optional pass-through for future multi-file hydration tuning experiments. Omitted by default
  // so existing behavior remains unchanged until a caller explicitly opts in.
  public constructor(multiFileHydrationOverrides?: MultiFileHydrationOverrides) {
    this.multiFileHydrationOverrides = multiFileHydrationOverrides;
  }

  public initialize(args: DataSourceFactoryInitializeArgs): Player | undefined {
    if (args.params?.url == undefined) {
      return;
    }
    const urls = args.params.url.split(",");

    let nextExtension: string | undefined = undefined;
    let extension = "";

    urls.forEach((url) => {
      extension = path.extname(new URL(url).pathname);
      nextExtension = this.checkExtensionMatch(extension, nextExtension);
    });

    const initWorker = initWorkers[extension]!;

    const initArgs =
      urls.length === 1
        ? { url: urls[0] }
        : addMultiFileHydrationOverrides({ urls }, this.multiFileHydrationOverrides);
    const source = new WorkerSerializedIterableSource({ initWorker, initArgs });

    return new IterablePlayer({
      source,
      name: urls.join(),
      fileCount: urls.length,
      metricsCollector: args.metricsCollector,
      urlParams: { urls },
      sourceId: this.id,
      readAheadDuration: { sec: 10, nsec: 0 },
      // MCAP can carry foxglove.CompressedVideo. Some codecs (e.g. H.265) cannot decode a P/B-frame
      // in isolation, so on a backward seek the backfill is expanded to include the preceding GOP.
      // A no-op for non-video (e.g. .bag) sources.
      expandBackfill: expandVideoSeekBackfill,
    });
  }

  private checkExtensionMatch(fileExtension: string, previousExtension?: string): string {
    if (previousExtension != undefined && previousExtension !== fileExtension) {
      throw new Error(t("openDialog:sameFileType"));
    }
    return fileExtension;
  }

  #validateUrl(newValue: string): Error | undefined {
    try {
      const url = new URL(newValue);
      const extension = path.extname(url.pathname) as AllowedFileExtensions;

      if (extension.length === 0) {
        return new Error(t("openDialog:missingFilename"));
      }

      if (!this.supportedFileTypes.includes(extension)) {
        const supportedExtensions = new Intl.ListFormat(i18n.resolvedLanguage, {
          style: "long",
        }).format(this.supportedFileTypes);
        return new Error(t("openDialog:supportedExtensions", { extensions: supportedExtensions }));
      }

      return undefined;
    } catch (err: unknown) {
      console.error(err);
      return new Error(t("openDialog:invalidUrl"));
    }
  }
}

export default RemoteDataSourceFactory;
