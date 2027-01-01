// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import type { FileProbeReader } from "@lichtblick/suite";

import { desktopMedia } from "@lichtblick/suite-base/desktopMedia";
import { AllowedFileExtensions } from "@lichtblick/suite-base/constants/allowedFileExtensions";
import type {
  IDataSourceFactory,
  DataSourceFactoryInitializeArgs,
} from "@lichtblick/suite-base/context/PlayerSelectionContext";
import { IterablePlayer } from "@lichtblick/suite-base/players/IterablePlayer";
import { WorkerSerializedIterableSource } from "@lichtblick/suite-base/players/IterablePlayer/WorkerSerializedIterableSource";
import { expandVideoSeekBackfill } from "@lichtblick/suite-base/players/IterablePlayer/videoSeekBackfill";
import type { Player } from "@lichtblick/suite-base/players/types";
import { isRecordHeader, RECORD_PROBE_BYTES } from "@lichtblick/suite-base/util/probeRecord";
import { mergeMultipleFileNames } from "@lichtblick/suite-base/util/mergeMultipleFileName";

export class RecordDataSourceFactory implements IDataSourceFactory {
  public id = "apollo-record";
  public type = "file" as const;
  public displayName = "Apollo Cyber Record";
  public iconName: IDataSourceFactory["iconName"] = "OpenFile";
  public supportedFileTypes = [AllowedFileExtensions.RECORD];
  public supportsMultiFile = true;
  public supportsTimeline = true;

  public async probeFile(reader: FileProbeReader): Promise<boolean> {
    return (
      reader.size >= RECORD_PROBE_BYTES &&
      isRecordHeader(await reader.read(0, RECORD_PROBE_BYTES), reader.size)
    );
  }

  public initialize(args: DataSourceFactoryInitializeArgs): Player | undefined {
    const files = args.file ? [args.file] : args.files;
    if (files == undefined || files.length === 0) {
      return undefined;
    }
    const source = new WorkerSerializedIterableSource({
      initWorker: () =>
        new Worker(
          // foxglove-depcheck-used: babel-plugin-transform-import-meta
          new URL(
            "@lichtblick/suite-base/players/IterablePlayer/Record/RecordSourceWorker.worker",
            import.meta.url,
          ),
        ),
      initArgs: { files, params: files.length === 1 ? args.params : undefined },
      jpegDecoder: desktopMedia?.jpegDecoder,
    });
    return new IterablePlayer({
      source,
      sourceId: this.id,
      metricsCollector: args.metricsCollector,
      name: mergeMultipleFileNames(files.map((f) => f.name)),
      fileCount: files.length,
      expandBackfill: expandVideoSeekBackfill,
    });
  }
}
