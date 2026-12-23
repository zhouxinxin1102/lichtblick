// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import * as Comlink from "@lichtblick/comlink";

import { IterableSourceInitializeArgs } from "../IIterableSource";
import { WorkerSerializedIterableSourceWorker } from "../WorkerSerializedIterableSourceWorker";
import {
  loadRecordedSource,
  RecordedSourceAdapter,
  recordedSourceError,
} from "./RecordedSourceAdapter";

Comlink.expose(({ workerSource, params }: IterableSourceInitializeArgs) => {
  try {
    const plugin = loadRecordedSource(workerSource ?? "", params ?? {});
    return Comlink.proxy(
      new WorkerSerializedIterableSourceWorker(new RecordedSourceAdapter(plugin)),
    );
  } catch (error: unknown) {
    throw recordedSourceError(
      error,
      "Cannot load recorded source worker. Check its createSource export.",
    );
  }
});
