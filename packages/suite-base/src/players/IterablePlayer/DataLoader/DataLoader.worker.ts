// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import * as Comlink from "@lichtblick/comlink";

import { IterableSourceInitializeArgs } from "../IIterableSource";
import { WorkerSerializedIterableSourceWorker } from "../WorkerSerializedIterableSourceWorker";
import { DataLoaderSource } from "./DataLoaderSource";

export function initialize({
  files,
  params,
}: IterableSourceInitializeArgs): WorkerSerializedIterableSourceWorker {
  const url = params?.wasmUrl;
  if (files == undefined || files.length === 0 || !url) {
    throw new Error("Missing files or Data Loader");
  }
  const reader = new FileReaderSync();
  const inputs = new Map(
    files.map((file) => [
      file.name,
      {
        size: file.size,
        read: (offset: number, length: number) =>
          new Uint8Array(reader.readAsArrayBuffer(file.slice(offset, offset + length))),
      },
    ]),
  );
  if (inputs.size !== files.length) {
    throw new Error("Data Loader requires distinct file names");
  }
  return Comlink.proxy(new WorkerSerializedIterableSourceWorker(new DataLoaderSource(url, inputs)));
}
Comlink.expose(initialize);
