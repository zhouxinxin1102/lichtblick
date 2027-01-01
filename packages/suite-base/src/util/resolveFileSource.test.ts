// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { readFileSync } from "fs";
import path from "path";

import type { FileProbeReader } from "@lichtblick/suite";

import type { IDataSourceFactory } from "../context/PlayerSelectionContext";
import { isRecordHeader, RECORD_PROBE_BYTES } from "./probeRecord";
import { resolveFileSources } from "./resolveFileSource";

const fixture = new Uint8Array(
  readFileSync(path.join(__dirname, "../players/IterablePlayer/Record/demo.record")),
);
const record: IDataSourceFactory = {
  id: "record",
  displayName: "Record",
  type: "file",
  supportedFileTypes: [".record"],
  supportsMultiFile: true,
  initialize: jest.fn(),
  probeFile: async (reader) =>
    reader.size >= RECORD_PROBE_BYTES &&
    isRecordHeader(await reader.read(0, RECORD_PROBE_BYTES), reader.size),
};
const legacy: IDataSourceFactory = {
  id: "legacy",
  displayName: "Legacy",
  type: "file",
  supportedFileTypes: [".mcap"],
  initialize: jest.fn(),
};
function file(name: string, data = fixture): File {
  return new File([new Uint8Array(data)], name);
}

it("recognizes the same real Record under arbitrary names, including a misleading known suffix", async () => {
  for (const name of [
    "drive",
    "drive.bin",
    "drive.record.00001",
    "drive.mcap",
    "drive.json",
    "drive.foxe",
  ]) {
    expect((await resolveFileSources([legacy, record], [file(name)])).candidates).toEqual([record]);
  }
});

it("accepts mixed suffixes only when every file is accepted by the same data source", async () => {
  expect(
    (await resolveFileSources([record, legacy], [file("one.bin"), file("two")])).candidates,
  ).toEqual([record]);
  expect(
    (
      await resolveFileSources(
        [record, legacy],
        [file("one.bin"), file("two.mcap", new Uint8Array([1]))],
      )
    ).candidates,
  ).toEqual([]);
});

it("rejects fake or short record headers, even with a .record suffix", async () => {
  const damaged = fixture.slice();
  damaged[17] = 9; // Unknown major version.
  for (const bytes of [new Uint8Array(3000), fixture.slice(0, 100), damaged]) {
    expect((await resolveFileSources([record], [file("fake.record", bytes)])).candidates).toEqual(
      [],
    );
  }
});

it("retains suffix-only plugin compatibility when no content probe recognizes a file", async () => {
  expect(
    (await resolveFileSources([legacy, record], [file("legacy.MCAP", new Uint8Array([1]))]))
      .candidates,
  ).toEqual([legacy]);
  expect(
    (await resolveFileSources([legacy, record], [file("other.dat", new Uint8Array([1]))]))
      .candidates,
  ).toEqual([]);
});

it("limits probe reads, handles failed probes and supports a loader without a suffix", async () => {
  const malformed: IDataSourceFactory = {
    ...record,
    id: "bad",
    probeFile: async (reader) => {
      await reader.read(0, 65537);
      return true;
    },
  };
  const recoverable = { ...record, id: "without-suffix", supportedFileTypes: undefined };
  expect(
    (await resolveFileSources([malformed, recoverable], [file("drive.xyz")])).candidates,
  ).toEqual([recoverable]);
  const readBudget = jest.fn(async (reader: FileProbeReader) => {
    for (let i = 0; i < 17; i++) {
      await reader.read(0, 1);
    }
    return true;
  });
  expect(
    (await resolveFileSources([{ ...record, probeFile: readBudget }], [file("drive.xyz")]))
      .candidates,
  ).toEqual([]);
});

it("offers multiple recognized sources rather than arbitrarily selecting one", async () => {
  const other = { ...record, id: "second" };
  expect((await resolveFileSources([record, other], [file("drive")])).candidates).toEqual([
    record,
    other,
  ]);
});
