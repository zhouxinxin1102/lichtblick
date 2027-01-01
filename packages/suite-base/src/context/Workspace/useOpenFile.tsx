// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { closeSnackbar, enqueueSnackbar } from "notistack";
import { useCallback, useMemo } from "react";

import {
  IDataSourceFactory,
  usePlayerSelection,
} from "@lichtblick/suite-base/context/PlayerSelectionContext";
import { FileSourceChoice } from "@lichtblick/suite-base/components/FileSourceChoice";
import { FILE_ACCEPT_TYPE } from "@lichtblick/suite-base/context/Workspace/constants";
import { normalizeExtensions } from "@lichtblick/suite-base/context/Workspace/utils";
import { resolveFileSources } from "@lichtblick/suite-base/util/resolveFileSource";
import showOpenFilePicker from "@lichtblick/suite-base/util/showOpenFilePicker";

export function useOpenFile(sources: readonly IDataSourceFactory[]): () => Promise<void> {
  const { selectSource } = usePlayerSelection();

  const throwErrorAndSnackbar = (message: string): void => {
    enqueueSnackbar(message, { variant: "error" });
    throw new Error(message);
  };

  const allExtensions = useMemo(() => {
    return sources.reduce<string[]>((all, source) => {
      if (!source.supportedFileTypes) {
        return all;
      }

      return [...all, ...source.supportedFileTypes];
    }, []);
  }, [sources]);

  const normalizeExtensionsArray = useMemo(
    () => normalizeExtensions(allExtensions),
    [allExtensions],
  );

  return useCallback(async () => {
    const hasProbe = sources.some(
      (source) => source.type === "file" && source.probeFile != undefined,
    );
    const filesHandle = await showOpenFilePicker({
      multiple: true,
      // A filter is only a hint; content-aware loaders must be able to pick any file.
      types:
        !hasProbe && normalizeExtensionsArray.length > 0
          ? [
              {
                description: normalizeExtensionsArray.join(", "),
                accept: { [FILE_ACCEPT_TYPE]: normalizeExtensionsArray },
              },
            ]
          : undefined,
    });
    if (filesHandle.length === 0) {
      return;
    }
    const files = await Promise.all(filesHandle.map(async (handle) => await handle.getFile()));
    const result = await resolveFileSources(sources, files);
    const select = (source: IDataSourceFactory) => {
      selectSource(source.id, { type: "file", handles: filesHandle });
    };
    if (result.candidates.length === 1) {
      select(result.candidates[0]!);
    } else if (result.candidates.length > 1) {
      enqueueSnackbar("Multiple data sources recognize these files", {
        variant: "info",
        persist: true,
        action: (key) => (
          <FileSourceChoice
            sources={result.candidates}
            onCancel={() => closeSnackbar(key)}
            onSelect={(source) => {
              closeSnackbar(key);
              select(source);
            }}
          />
        ),
      });
    } else {
      const manual =
        files.length === 1
          ? sources.filter(
              (source) =>
                source.type === "file" && !source.disabledReason && source.probeFile != undefined,
            )
          : [];
      if (manual.length > 0) {
        enqueueSnackbar(result.error ?? "No data source recognized this file", {
          variant: "error",
          persist: true,
          action: (key) => (
            <FileSourceChoice
              sources={manual}
              onCancel={() => closeSnackbar(key)}
              onSelect={(source) => {
                closeSnackbar(key);
                select(source);
              }}
            />
          ),
        });
        return;
      }
      throwErrorAndSnackbar(result.error ?? "No data source recognized these files");
    }
  }, [normalizeExtensionsArray, selectSource, sources]);
}
