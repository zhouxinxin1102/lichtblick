// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "fs/promises";
import os from "os";
import path from "path";

import { listMedia, resolveMediaFile } from "./mediaFiles";

it("lists directories, Record segments and MCAPs and validates again on open", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "media-"));
  try {
    const root = await realpath(temp);
    await mkdir(path.join(root, "logs"));
    await writeFile(path.join(root, "a.mcap"), "data");
    await writeFile(path.join(root, "b.record.00001"), "data");
    await writeFile(path.join(root, "b.record.exe"), "data");
    await writeFile(path.join(root, "notes.txt"), "text");
    expect(await listMedia(root, [])).toEqual([
      { name: "logs", directory: true },
      { name: "a.mcap", directory: false },
      { name: "b.record.00001", directory: false },
    ]);
    expect(await resolveMediaFile(root, ["a.mcap"])).toBe(path.join(root, "a.mcap"));
    expect(await resolveMediaFile(root, ["b.record.00001"])).toBe(
      path.join(root, "b.record.00001"),
    );
    await expect(resolveMediaFile(root, ["notes.txt"])).rejects.toThrow();
    for (const entry of ["..", ".", "/tmp", "a/b", "a\\b", "C:"]) {
      await expect(listMedia(root, [entry])).rejects.toThrow();
    }
    await symlink(path.dirname(root), path.join(root, "link"), "junction");
    await expect(listMedia(root, ["link"])).rejects.toThrow();
    await rm(path.join(root, "a.mcap"));
    await expect(resolveMediaFile(root, ["a.mcap"])).rejects.toThrow();
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

it("lists and opens actual Record files without a known suffix, without exposing unrelated files", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "media-probe-"));
  try {
    const root = await realpath(temp);
    const record = await readFile(
      path.resolve(__dirname, "../../../suite-base/src/players/IterablePlayer/Record/demo.record"),
    );
    for (const name of ["drive", "drive.dat", "drive.json"]) {
      await writeFile(path.join(root, name), record);
      expect(await resolveMediaFile(root, [name])).toBe(path.join(root, name));
    }
    await writeFile(path.join(root, "unrelated.dat"), Buffer.alloc(record.length));
    expect((await listMedia(root, [])).map((entry) => entry.name)).toEqual([
      "drive",
      "drive.dat",
      "drive.json",
    ]);
    await expect(resolveMediaFile(root, ["unrelated.dat"])).rejects.toThrow();
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
