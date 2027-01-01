// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import type { FileProbe, FileProbeReader } from "@lichtblick/suite";

import type { IDataSourceFactory } from "../context/PlayerSelectionContext";
import { localFileExtension } from "./localFileExtension";

const PROBE_BYTE_LIMIT = 64 * 1024;
const PROBE_READ_LIMIT = 16;
const PROBE_TIMEOUT_MS = 2000;

async function probe(file: File, detector: FileProbe): Promise<boolean> {
  let remaining = PROBE_BYTE_LIMIT;
  let reads = PROBE_READ_LIMIT;
  let active = true;
  const reader: FileProbeReader = {
    name: file.name,
    size: file.size,
    async read(offset, length) {
      if (
        !active ||
        !Number.isSafeInteger(offset) ||
        !Number.isSafeInteger(length) ||
        offset < 0 ||
        length < 0 ||
        offset > file.size - length ||
        length > remaining ||
        reads <= 0
      ) {
        throw new Error("File probe read exceeds bounds or budget");
      }
      remaining -= length;
      reads--;
      return new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
    },
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(async () => (await detector(reader)) === true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), PROBE_TIMEOUT_MS);
      }),
    ]);
  } catch {
    return false;
  } finally {
    active = false;
    clearTimeout(timer);
  }
}

function matchesSuffix(source: IDataSourceFactory, file: File): boolean {
  const extension = localFileExtension(file.name).toLowerCase();
  return source.supportedFileTypes?.some((suffix) => suffix.toLowerCase() === extension) === true;
}

export type FileSourceResolution = {
  candidates: IDataSourceFactory[];
  error?: string;
};

/** Per-file content results are authoritative, with suffix-only loaders as a fallback.
 * All files must be accepted by the same loader; no partial or mixed-format opens. */
export async function resolveFileSources(
  sources: readonly IDataSourceFactory[],
  files: readonly File[],
  contentOnly = false,
): Promise<FileSourceResolution> {
  if (files.length === 0) {
    return { candidates: [] };
  }
  const eligible = sources.filter((source) => source.type === "file" && !source.disabledReason);
  let common = eligible;
  for (const file of files) {
    const detected: IDataSourceFactory[] = [];
    // Probe suffix matches first, then other detectors, without ever initializing a player.
    const probes = eligible
      .filter((source) => source.probeFile)
      .sort((a, b) => Number(matchesSuffix(b, file)) - Number(matchesSuffix(a, file)));
    for (const source of probes) {
      if (await probe(file, source.probeFile!)) {
        detected.push(source);
      }
    }
    const matches =
      detected.length > 0 || contentOnly
        ? detected
        : eligible.filter((source) => !source.probeFile && matchesSuffix(source, file));
    common = common.filter((source) => matches.includes(source));
    if (common.length === 0) {
      break;
    }
  }
  if (common.length === 0) {
    const extensions = [...new Set(files.map((file) => localFileExtension(file.name)))];
    return {
      candidates: [],
      error:
        extensions.length > 1
          ? `Multiple file extensions detected: ${extensions.join(", ")}. No common data source recognized all selected files.`
          : `Cannot find a source to handle files with extension ${extensions[0] || "(none)"}`,
    };
  }
  const supported = common.filter(
    (source) =>
      files.length === 1 ||
      source.supportsMultiFile === true ||
      files.every(
        (file) =>
          matchesSuffix(source, file) && localFileExtension(file.name).toLowerCase() === ".mcap",
      ),
  );
  if (supported.length === 0) {
    return { candidates: [], error: "The selected source does not support multiple files." };
  }
  // A positive probe with a matching hint beats a positive probe without one.
  const hinted = supported.filter((source) => files.every((file) => matchesSuffix(source, file)));
  return { candidates: hinted.length > 0 ? hinted : supported };
}
