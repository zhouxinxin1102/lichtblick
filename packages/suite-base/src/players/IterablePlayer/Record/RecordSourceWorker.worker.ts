// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import * as Comlink from "@lichtblick/comlink";

import type { IterableSourceInitializeArgs } from "../IIterableSource";
import { WorkerSerializedIterableSourceWorker } from "../WorkerSerializedIterableSourceWorker";
import { JpegRecordSource } from "./JpegRecordSource";
import type { JpegDecodeBridge } from "./jpegDecodeTypes";
import { RecordSource } from "./RecordSource";
import wasmUrl from "./reader.wasm";
import { MultiIterableSource } from "../shared/MultiIterableSource";

export async function initialize(
  { files, params }: IterableSourceInitializeArgs,
  jpegDecoder?: JpegDecodeBridge,
): Promise<WorkerSerializedIterableSourceWorker> {
  if (files == undefined || files.length === 0) {
    throw new Error("Cyber Record file required");
  }
  const module = await WebAssembly.compile(await (await fetch(wasmUrl)).arrayBuffer());
  const axis =
    params?.timeAxis === "measured" || params?.timeAxis === "published"
      ? params.timeAxis
      : "recorded";
  const options = { axis, rules: params?.timestampRules ?? "" } as const;
  class LocalRecord extends RecordSource {
    public constructor({ file }: { file: File }) {
      const reader = new FileReaderSync();
      super(
        module,
        file.size,
        (offset, length) =>
          new Uint8Array(reader.readAsArrayBuffer(file.slice(offset, offset + length))),
        options,
      );
    }
  }
  const source =
    files.length === 1
      ? new LocalRecord({ file: files[0]! })
      : new MultiIterableSource({ type: "files", files }, LocalRecord);
  return Comlink.proxy(
    new WorkerSerializedIterableSourceWorker(
      jpegDecoder && axis === "recorded" ? new JpegRecordSource(source, jpegDecoder) : source,
    ),
  );
}
Comlink.expose(initialize);
