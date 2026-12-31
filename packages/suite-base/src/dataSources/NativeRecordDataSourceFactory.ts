// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { AllowedFileExtensions } from "@lichtblick/suite-base/constants/allowedFileExtensions";
import type {
  IDataSourceFactory,
  DataSourceFactoryInitializeArgs,
} from "@lichtblick/suite-base/context/PlayerSelectionContext";
import { desktopMedia } from "@lichtblick/suite-base/desktopMedia";
import { NativePlayer } from "@lichtblick/suite-base/players/NativePlayer";
import type { Player } from "@lichtblick/suite-base/players/types";

export class NativeRecordDataSourceFactory implements IDataSourceFactory {
  public id = "apollo-record";
  public type = "file" as const;
  public displayName = "Apollo Cyber Record (Native)";
  public iconName: IDataSourceFactory["iconName"] = "OpenFile";
  public supportedFileTypes = [AllowedFileExtensions.RECORD];
  public supportsMultiFile = true;
  public initialize(args: DataSourceFactoryInitializeArgs): Player | undefined {
    const files = args.file ? [args.file] : args.files;
    if (files == undefined || files.length === 0) {
      return undefined;
    }
    if (!desktopMedia) {
      throw new Error("Missing desktop media bridge");
    }
    return new NativePlayer(files, desktopMedia);
  }
}
