// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { closeSnackbar, enqueueSnackbar } from "notistack";
import { useCallback } from "react";

import Logger from "@lichtblick/log";
import { AllowedFileExtensions } from "@lichtblick/suite-base/constants/allowedFileExtensions";
import { ExtensionData } from "@lichtblick/suite-base/context/ExtensionCatalogContext";
import {
  DataSourceArgs,
  IDataSourceFactory,
} from "@lichtblick/suite-base/context/PlayerSelectionContext";
import { useInstallingExtensionsState } from "@lichtblick/suite-base/hooks/useInstallingExtensionsState";
import { useLayoutTransfer } from "@lichtblick/suite-base/hooks/useLayoutTransfer";
import { Namespace } from "@lichtblick/suite-base/types";
import { resolveFileSources } from "@lichtblick/suite-base/util/resolveFileSource";
import { FileSourceChoice } from "@lichtblick/suite-base/components/FileSourceChoice";

type UseHandleFiles = {
  handleFiles: (files: File[], namespace?: Namespace) => Promise<void>;
};

type UseHandleFilesProps = {
  availableSources: readonly IDataSourceFactory[];
  selectSource: (sourceId: string, args?: DataSourceArgs) => void;
  isPlaying: boolean;
  playerEvents: {
    play: (() => void) | undefined;
    pause: (() => void) | undefined;
  };
};

const log = Logger.getLogger(__filename);

export function useHandleFiles({
  availableSources,
  selectSource,
  isPlaying,
  playerEvents: { play, pause },
}: UseHandleFilesProps): UseHandleFiles {
  const { installFoxeExtensions } = useInstallingExtensionsState({
    isPlaying,
    playerEvents: { play },
  });

  const { parseAndInstallLayout } = useLayoutTransfer();

  const handleFiles = useCallback(
    async (files: File[], namespace: Namespace = "local") => {
      if (files.length === 0) {
        return;
      }

      const extensionsData: ExtensionData[] = [];
      const otherFiles: File[] = [];
      const layoutFiles: File[] = [];

      for (const file of files) {
        try {
          const isExtension = file.name.endsWith(AllowedFileExtensions.FOXE);
          const isLayout = file.name.endsWith(AllowedFileExtensions.JSON);
          // Valid recordings may even use a reserved suffix. Do not import them as layouts/extensions.
          if (
            (isExtension || isLayout) &&
            (await resolveFileSources(availableSources, [file], true)).candidates.length > 0
          ) {
            otherFiles.push(file);
          } else if (isExtension) {
            const buffer = await file.arrayBuffer();
            extensionsData.push({ buffer: new Uint8Array(buffer), file, namespace });
          } else if (isLayout) {
            layoutFiles.push(file);
          } else {
            otherFiles.push(file);
          }
        } catch (error) {
          log.error(`Error reading file ${file.name}`, error);
        }
      }

      if (layoutFiles.length > 0) {
        pause?.();
        layoutFiles.forEach(async (file) => {
          await parseAndInstallLayout(file, namespace);
        });
      }

      if (extensionsData.length > 0) {
        pause?.();
        await installFoxeExtensions(extensionsData);
      }

      if (otherFiles.length > 0) {
        const result = await resolveFileSources(availableSources, otherFiles);
        const select = (source: IDataSourceFactory) =>
          selectSource(source.id, { type: "file", files: otherFiles });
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
            otherFiles.length === 1
              ? availableSources.filter(
                  (source) =>
                    source.type === "file" &&
                    !source.disabledReason &&
                    source.probeFile != undefined,
                )
              : [];
          enqueueSnackbar(result.error ?? "The file format is not supported.", {
            variant: "error",
            ...(manual.length > 0 && {
              persist: true,
              action: (key: import("notistack").SnackbarKey) => (
                <FileSourceChoice
                  sources={manual}
                  onCancel={() => closeSnackbar(key)}
                  onSelect={(source) => {
                    closeSnackbar(key);
                    select(source);
                  }}
                />
              ),
            }),
          });
        }
      }
    },
    [availableSources, installFoxeExtensions, parseAndInstallLayout, pause, selectSource],
  );

  return { handleFiles };
}
