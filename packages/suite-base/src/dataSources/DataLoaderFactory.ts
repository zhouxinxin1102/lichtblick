// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { RegisteredDataLoader } from "../context/ExtensionCatalogContext";
import { IDataSourceFactory } from "../context/PlayerSelectionContext";
import { IterablePlayer } from "../players/IterablePlayer";
import { WorkerSerializedIterableSource } from "../players/IterablePlayer/WorkerSerializedIterableSource";
import { mergeMultipleFileNames } from "../util/mergeMultipleFileName";

export function withDataLoaders(
  builtins: readonly IDataSourceFactory[],
  loaders: readonly RegisteredDataLoader[],
): readonly IDataSourceFactory[] {
  if (loaders.length === 0) {
    return builtins;
  }
  const sources = [...builtins];
  for (const suffix of new Set(loaders.map((d) => d.supportedFileType))) {
    if (
      [".foxe", ".json"].includes(suffix) ||
      builtins.some((s) => s.supportedFileTypes?.includes(suffix) === true)
    ) {
      continue;
    }
    const matches = loaders.filter((d) => d.supportedFileType === suffix);
    const registration = matches[0]!;
    const id =
      "data-loader:" +
      (registration.namespace ?? "local") +
      ":" +
      registration.extensionId +
      ":" +
      suffix;
    sources.push({
      id,
      type: "file",
      displayName: registration.extensionId,
      iconName: "OpenFile",
      supportedFileTypes: [suffix],
      supportsMultiFile: registration.supportsMultiFile === true,
      initialize(args) {
        if (matches.length > 1) {
          throw new Error("Multiple Data Loaders registered for " + suffix);
        }
        const files = args.files ?? (args.file ? [args.file] : []);
        if (
          files.length === 0 ||
          files.some((file) => !file.name.endsWith(suffix)) ||
          (files.length > 1 && registration.supportsMultiFile !== true)
        ) {
          throw new Error("Invalid file selection for " + suffix);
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
