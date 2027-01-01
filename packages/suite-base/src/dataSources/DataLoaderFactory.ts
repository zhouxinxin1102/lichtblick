// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { RegisteredDataLoader } from "../context/ExtensionCatalogContext";
import { IDataSourceFactory } from "../context/PlayerSelectionContext";
import { IterablePlayer } from "../players/IterablePlayer";
import { WorkerSerializedIterableSource } from "../players/IterablePlayer/WorkerSerializedIterableSource";
import { localFileExtension } from "../util/localFileExtension";
import { mergeMultipleFileNames } from "../util/mergeMultipleFileName";

export function withDataLoaders(
  builtins: readonly IDataSourceFactory[],
  loaders: readonly RegisteredDataLoader[],
): readonly IDataSourceFactory[] {
  if (loaders.length === 0) {
    return builtins;
  }
  const sources = [...builtins];
  // Legacy registrations retain their old suffix-based IDs and collision behavior.
  // Content-aware registrations remain visible even if a built-in owns the suffix.
  const legacy = loaders.filter((loader) => loader.probeFile == undefined);
  const groups = [...new Set(legacy.map((loader) => loader.supportedFileType))].flatMap(
    (suffix) => {
      if (
        suffix == undefined ||
        [".foxe", ".json"].includes(suffix) ||
        builtins.some((source) => source.supportedFileTypes?.includes(suffix) === true)
      ) {
        return [];
      }
      return [legacy.filter((loader) => loader.supportedFileType === suffix)];
    },
  );
  groups.push(
    ...loaders.filter((loader) => loader.probeFile != undefined).map((loader) => [loader]),
  );
  for (const matches of groups) {
    const registration = matches[0]!;
    const suffix = registration.supportedFileType;
    const key = suffix ?? ("id" in registration ? registration.id : undefined);
    const id =
      "data-loader:" +
      (registration.namespace ?? "local") +
      ":" +
      registration.extensionId +
      ":" +
      (suffix ?? "content:" + key);
    sources.push({
      id,
      type: "file",
      displayName: registration.extensionId,
      iconName: "OpenFile",
      supportedFileTypes: suffix ? [suffix] : undefined,
      probeFile: registration.probeFile,
      supportsMultiFile: registration.supportsMultiFile === true,
      initialize(args) {
        if (matches.length > 1) {
          throw new Error("Multiple Data Loaders registered for " + key);
        }
        const files = args.files ?? (args.file ? [args.file] : []);
        if (
          files.length === 0 ||
          (!registration.probeFile &&
            files.some(
              (file) =>
                !suffix || localFileExtension(file.name).toLowerCase() !== suffix.toLowerCase(),
            )) ||
          (files.length > 1 && registration.supportsMultiFile !== true)
        ) {
          throw new Error("Invalid file selection for " + key);
        }
        const source = new WorkerSerializedIterableSource({
          initWorker: () =>
            new Worker(
              new URL(
                "@lichtblick/suite-base/players/IterablePlayer/DataLoader/DataLoader.worker",
                import.meta.url,
              ),
            ),
          initArgs: { files, params: { wasmUrl: registration.wasmUrl } },
        });
        return new IterablePlayer({
          source,
          sourceId: id,
          name: mergeMultipleFileNames(files.map((f) => f.name)),
          fileCount: files.length,
          metricsCollector: args.metricsCollector,
        });
      },
    });
  }
  return sources;
}
