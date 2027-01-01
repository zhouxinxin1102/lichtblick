// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { constants } from "fs";
import { access, lstat, open, readdir, realpath } from "fs/promises";
import path from "path";

import { isRecordHeader, RECORD_PROBE_BYTES } from "@lichtblick/suite-base/src/util/probeRecord";

const knownMediaSuffix = /\.(?:mcap|record(?:\.\d+(?:\.\d{14})?)?)$/i;

async function isRecordFile(file: string): Promise<boolean> {
  try {
    const handle = await open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size < RECORD_PROBE_BYTES) {
        return false;
      }
      const bytes = Buffer.alloc(RECORD_PROBE_BYTES);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      return isRecordHeader(bytes.subarray(0, bytesRead), stat.size);
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

export async function resolveMediaPath(root: string, parts: readonly string[]): Promise<string> {
  if (!Array.isArray(parts) || parts.length > 128 || (await realpath(root)) !== root) {
    throw new Error("Invalid directory grant");
  }
  let current = root;
  for (const part of parts) {
    if (typeof part !== "string" || !part || part === "." || part === ".." || /[\\/:]/.test(part)) {
      throw new Error("Invalid file name");
    }
    current = path.join(current, part);
    if ((await lstat(current)).isSymbolicLink() || (await realpath(current)) !== current) {
      throw new Error("Links are not supported");
    }
  }
  return current;
}

export async function listMedia(
  root: string,
  parts: readonly string[],
): Promise<{ name: string; directory: boolean }[]> {
  const entries = await readdir(await resolveMediaPath(root, parts), { withFileTypes: true });
  const files: { name: string; directory: boolean }[] = [];
  // Keep the number of open descriptors bounded even in very large folders.
  for (let i = 0; i < entries.length; i += 16) {
    const matches = await Promise.all(
      entries.slice(i, i + 16).map(async (entry) => {
        if (entry.isDirectory()) {
          return { name: entry.name, directory: true };
        }
        if (
          entry.isFile() &&
          (knownMediaSuffix.test(entry.name) ||
            (await isRecordFile(
              await resolveMediaPath(root, [...parts, entry.name]).catch(() => ""),
            )))
        ) {
          return { name: entry.name, directory: false };
        }
        return undefined;
      }),
    );
    for (const match of matches) {
      if (match) {
        files.push(match);
      }
    }
  }
  return files.sort((a, b) =>
    b.directory !== a.directory
      ? Number(b.directory) - Number(a.directory)
      : a.name.localeCompare(b.name, undefined, { numeric: true }),
  );
}

export async function resolveMediaFile(root: string, parts: readonly string[]): Promise<string> {
  const file = await resolveMediaPath(root, parts);
  if (
    !(await lstat(file)).isFile() ||
    (!knownMediaSuffix.test(file) && !(await isRecordFile(file)))
  ) {
    throw new Error("Only MCAP or Cyber Record files can be opened");
  }
  await access(file, 4);
  return file;
}
