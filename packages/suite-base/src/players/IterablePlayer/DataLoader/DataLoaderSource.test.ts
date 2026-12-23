// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { createHash } from "crypto";
import { readFileSync } from "fs";

import { signal } from "@lichtblick/den/async";

import { buildContributionPoints } from "../../../providers/helpers/buildContributionPoints";
import { IdbExtensionLoader } from "../../../services/extension/IdbExtensionLoader";
import { DeserializingIterableSource } from "../DeserializingIterableSource";
import { IterablePlayer } from "../IterablePlayer";
import { DataLoaderSource } from "./DataLoaderSource";

it("rejects a valid wasm module without the expected ABI", async () => {
  const source = new DataLoaderSource("data:application/wasm;base64,AGFzbQEAAAA=", new Map());
  await expect(source.initialize()).rejects.toThrow(/Data Loader memory/);
});

const fixture = process.env.APOLLO_FIXTURE ?? "";
if (fixture.length > 0) {
  it("installs the published FOXE and decodes the demo through the player deserializer", async () => {
    const foxeFileData = new Uint8Array(readFileSync(fixture + "/apollo.foxe"));
    expect(createHash("sha256").update(foxeFileData).digest("hex")).toBe(
      "905c8ba831d1b6c8e5e25ce0d1a481e8cf6c1bf44a8f78a996e56e8417751697",
    );
    const loader = new IdbExtensionLoader("local");
    const info = await loader.installExtension({ foxeFileData });
    const { raw } = await loader.loadExtension(info.id);
    const { dataLoaders } = buildContributionPoints(info, raw);
    expect(dataLoaders).toMatchObject([{ supportedFileType: ".record", supportsMultiFile: true }]);
    const url = dataLoaders![0]!.wasmUrl;
    const bytes = readFileSync(fixture + "/demo.record");
    const input = (data: Uint8Array) => ({
      size: data.length,
      read: (offset: number, length: number) => data.subarray(offset, offset + length),
    });
    const source = new DataLoaderSource(url, new Map([["demo.record", input(bytes)]]));
    const decoded = new DeserializingIterableSource(source);
    const init = await decoded.initialize();
    expect(init.topics.map((t) => t.name).sort()).toEqual(["/demo/point", "/demo/status"]);
    for (const topic of init.topics) {
      expect(topic.schemaName).toBeDefined();
      expect(init.datatypes.has(topic.schemaName!)).toBe(true);
    }
    const topics = new Map(init.topics.map((t) => [t.name, { topic: t.name }]));
    const all = decoded.messageIterator({
      topics,
      start: init.start,
      end: init.end,
    });
    const controller = new AbortController();
    const point = decoded.messageIterator({
      topics: new Map([["/demo/point", { topic: "/demo/point" }]]),
      abort: controller.signal,
    });
    expect((await point.next()).value).toMatchObject({
      msgEvent: { topic: "/demo/point", message: { label: "point-0" } },
    });
    let count = 0;
    for await (const entry of all) {
      if (entry.type === "message-event") {
        count++;
      }
    }
    expect(count).toBe(30);
    expect((await point.next()).value).toMatchObject({
      msgEvent: { message: { label: "point-1" } },
    });
    controller.abort();
    expect((await point.next()).done).toBe(true);
    for (const time of [init.end, init.start, init.end]) {
      const messages = await decoded.getBackfillMessages({ topics, time });
      expect(messages.find((m) => m.topic === "/demo/point")?.message).toMatchObject({
        label: time === init.start ? "point-0" : "point-14",
      });
    }
    expect(
      (
        await source
          .messageIterator({
            topics,
            start: { sec: init.end.sec + 1, nsec: 0 },
          })
          .next()
      ).done,
    ).toBe(true);
    const pending = source.messageIterator({ topics });
    await pending.next();
    await source.terminate();
    expect((await pending.next()).done).toBe(true);
    await expect(
      new DataLoaderSource(
        url,
        new Map([["bad.record", input(bytes.subarray(0, 10))]]),
      ).initialize(),
    ).rejects.toThrow();
    const multi = new DataLoaderSource(
      url,
      new Map([
        ["a.record", input(bytes)],
        ["b.record", input(bytes)],
      ]),
    );
    const metadata = await multi.initialize();
    expect(metadata.topicStats.get("/demo/point")?.numMessages).toBe(30);
    let total = 0;
    for await (const entry of multi.messageIterator({ topics })) {
      if (entry.type === "message-event") {
        total++;
      }
    }
    expect(total).toBe(60);
    await multi.terminate();

    const player = new IterablePlayer({
      source: new DataLoaderSource(url, new Map([["demo.record", input(bytes)]])),
      sourceId: "apollo",
      enablePreload: false,
    });
    let received = signal<unknown>();
    let playerDatatypes: typeof init.datatypes | undefined;
    player.setListener(async (state) => {
      const event = state.activeData?.messages[0];
      if (state.activeData) {
        playerDatatypes = state.activeData.datatypes;
      }
      if (event) {
        const notification = received;
        setTimeout(() => { notification.resolve(event.message); }, 0);
      }
    });
    try {
      player.setSubscriptions([{ topic: "/demo/point" }]);
      expect(await received).toMatchObject({ label: "point-0" });
      for (const topic of init.topics) {
        expect(playerDatatypes?.has(topic.schemaName!)).toBe(true);
      }
      for (const index of [12, 3, 12]) {
        received = signal<unknown>();
        player.seekPlayback({
          sec: init.start.sec + Math.floor(index / 10),
          nsec: (index % 10) * 100000000,
        });
        expect(await received).toMatchObject({ label: "point-" + String(index) });
      }
      received = signal<unknown>();
      player.setSubscriptions([{ topic: "/demo/status" }]);
      expect(await received).toMatchObject({ text: "busy" });
      received = signal<unknown>();
      player.startPlayback();
      expect(await received).toMatchObject({ text: "ok" });
    } finally {
      player.close();
      await player.isClosed;
    }
    await loader.uninstallExtension(info.id);
  });
}
