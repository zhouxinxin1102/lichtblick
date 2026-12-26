// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Server } from "http";
import { AddressInfo } from "net";

import * as Comlink from "@lichtblick/comlink";
import { signal } from "@lichtblick/den/async";

import { withRecordedSources } from "./RecordedSourceFactory";
import { IterablePlayer } from "../players/IterablePlayer";
import { RecordedSession } from "../players/IterablePlayer/RecordedSource/RecordedSession";
import {
  loadRecordedSource,
  RecordedSourceAdapter,
} from "../players/IterablePlayer/RecordedSource/RecordedSourceAdapter";
import { WorkerSerializedIterableSourceWorker } from "../players/IterablePlayer/WorkerSerializedIterableSourceWorker";
import NoopMetricsCollector from "../players/NoopMetricsCollector";
import { PlayerPresence, PlayerState } from "../players/types";
import { buildContributionPoints } from "../providers/helpers/buildContributionPoints";
import { IdbExtensionLoader } from "../services/extension/IdbExtensionLoader";
import ExtensionBuilder from "../testing/builders/ExtensionBuilder";
import { parseAppURLState, updateAppURLState } from "../util/appURLState";

const build = jest.requireActual<() => Promise<Uint8Array>>(
  "../../../../examples/recorded-source/build.cjs",
);
const server = jest.requireActual<Server>("../../../../examples/recorded-source/server.cjs");

// This harness runs both Comlink endpoints in Node. Closing a fake worker does
// not tear down the guest realm and its nested proxy ports like Worker.terminate().
const NativeChannel = globalThis.MessageChannel;
const channels = new Set<MessageChannel>();
beforeEach(() => {
  globalThis.MessageChannel = class extends NativeChannel {
    public constructor() {
      super();
      channels.add(this);
    }
  };
});
afterEach(() => {
  globalThis.MessageChannel = NativeChannel;
  for (const { port1, port2 } of channels) {
    port1.close();
    port2.close();
  }
  channels.clear();
});

function channel() {
  const { port1, port2 } = new MessageChannel();
  Comlink.expose(
    ({ workerSource, params }: { workerSource: string; params: Record<string, string> }) => {
      const plugin = loadRecordedSource(workerSource, params);
      return Comlink.proxy(
        new WorkerSerializedIterableSourceWorker(new RecordedSourceAdapter(plugin)),
      );
    },
    port2,
  );
  return Object.assign(port1, {
    terminate: jest.fn(() => {
      port1.close();
      port2.close();
    }),
  });
}

it("installs the external demo, opens its form parameters and seeks through Comlink", async () => {
  const loader = new IdbExtensionLoader("local");
  const info = await loader.installExtension({ foxeFileData: await build() });
  const { raw } = await loader.loadExtension(info.id);
  const registrations = buildContributionPoints(info, raw).recordedSources!;
  const [factory] = withRecordedSources([], registrations);
  expect(factory).toMatchObject({
    type: "connection",
    ephemeral: true,
    formConfig: { fields: [{ id: "endpoint" }, { id: "recording" }] },
  });
  expect(withRecordedSources([], registrations)[0]).toBe(factory);
  expect(withRecordedSources([], [...registrations, ...registrations])).toHaveLength(0);
  expect(
    withRecordedSources([], [{ ...registrations[0]!, extensionId: "other" }])[0]?.id,
  ).not.toEqual(factory!.id);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const endpoint = "http://127.0.0.1:" + String((server.address() as AddressInfo).port);
  const original = globalThis.Worker;
  globalThis.Worker = jest.fn(channel) as unknown as typeof Worker;
  const player = factory!.initialize({
    params: { endpoint, recording: "demo" },
    metricsCollector: new NoopMetricsCollector(),
  }) as IterablePlayer;
  try {
    let received = signal<unknown>();
    let latest: PlayerState | undefined;
    player.setListener(async (state) => {
      latest = state;
      const event = state.activeData?.messages[0];
      if (event) {
        const done = received;
        setTimeout(() => {
          done.resolve(event.message);
        }, 0);
      }
    });
    player.setSubscriptions([{ topic: "/right" }]);
    expect(await received).toEqual({ value: 100 });
    expect(latest?.activeData?.datatypes.get("demo.Value")).toMatchObject({
      definitions: [expect.objectContaining({ name: "value", type: "float64" })],
    });
    received = signal<unknown>();
    player.seekPlayback({ sec: 5, nsec: 1 });
    expect(await received).toEqual({ value: 105 });
    received = signal<unknown>();
    player.setPlaybackSpeed(10);
    player.startPlayback();
    expect(await received).toEqual({ value: 106 });
  } finally {
    player.close();
    await player.isClosed;
    globalThis.Worker = original;
    server.closeAllConnections();
    server.close();
    await loader.uninstallExtension(info.id);
  }
});

it("installs the Range MCAP FOXE and restores two remote files from a URL before seeking and playing", async () => {
  const { build: buildRangeMcap } = jest.requireActual<{ build: () => Promise<Uint8Array> }>(
    "../../../../examples/range-mcap/build.cjs",
  );
  const { createFixtures, createMockRangeServer } = jest.requireActual<{
    createFixtures: () => Promise<Map<string, Buffer>>;
    createMockRangeServer: (objects: Map<string, Buffer>) => Server;
  }>("../../../../examples/range-mcap/server.cjs");
  const loader = new IdbExtensionLoader("local");
  const info = await loader.installExtension({ foxeFileData: await buildRangeMcap() });
  const { raw } = await loader.loadExtension(info.id);
  const [factory] = withRecordedSources([], buildContributionPoints(info, raw).recordedSources!);
  expect(factory).toMatchObject({
    type: "connection",
    ephemeral: true,
    formConfig: { fields: [{ id: "endpoint" }, { id: "objects", multiline: true }] },
  });

  const files = await createFixtures();
  const specialPath = "cos://demo/感知 & #2.mcap";
  files.set(specialPath, files.get("cos://demo/right")!);
  files.delete("cos://demo/right");
  const mock = createMockRangeServer(files);
  await new Promise<void>((resolve, reject) => {
    mock.once("error", reject);
    mock.listen(0, "127.0.0.1", resolve);
  });
  const original = globalThis.Worker;
  globalThis.Worker = jest.fn(channel) as unknown as typeof Worker;
  const params = {
    endpoint: "http://127.0.0.1:" + String((mock.address() as AddressInfo).port),
    objects: "cos://demo/left\n" + specialPath,
  };
  const link = updateAppURLState(new URL("http://localhost/?layout=test"), {
    ds: factory!.id,
    dsParams: params,
  });
  const parsed = parseAppURLState(new URL(link.href));
  expect(parsed?.ds).toBe(factory!.id);
  expect(parsed?.dsParams).toEqual(params);
  expect(link.searchParams.get("layout")).toBe("test");
  const player = factory!.initialize({
    params: parsed?.dsParams,
    fromUrl: true,
    metricsCollector: new NoopMetricsCollector(),
  }) as IterablePlayer;
  try {
    let received = signal();
    let expected = 10;
    let lastState: PlayerState | undefined;
    let readCount = 0;
    mock.on("request", () => {
      readCount++;
    });
    const onState = async (state: PlayerState) => {
      lastState = state;
      if (state.presence === PlayerPresence.ERROR) {
        received.reject(new Error(state.alerts?.map((alert) => alert.message).join(", ")));
      }
      const values =
        state.activeData?.messages.map((event) => (event.message as { value: number }).value) ?? [];
      if (values.includes(expected)) {
        received.resolve();
      }
    };
    player.setListener(onState);
    async function waitForValue() {
      const timeout = setTimeout(() => {
        received.reject(
          new Error(
            `Waiting for value ${expected} (presence: ${lastState?.presence}, requests: ${readCount})`,
          ),
        );
      }, 10_000);
      try {
        await received;
      } finally {
        clearTimeout(timeout);
      }
    }

    player.setSubscriptions([{ topic: "/left" }]);
    await waitForValue();
    expect(lastState?.urlState?.parameters).toEqual(params);
    received = signal();
    expected = 50;
    player.seekPlayback({ sec: 6, nsec: 0 });
    await waitForValue();

    received = signal();
    expected = 32;
    player.setSubscriptions([{ topic: "/right" }]);
    await waitForValue();

    for (const [sec, nsec, value] of [
      [2, 1, 20],
      [3, 2, 32],
      [2, 1, 20],
    ] as const) {
      received = signal();
      expected = value;
      player.seekPlayback({ sec, nsec });
      await waitForValue();
    }
    received = signal();
    expected = 31;
    player.setPlaybackSpeed(10);
    player.startPlayback();
    await waitForValue();
  } finally {
    player.close();
    await player.isClosed;
    globalThis.Worker = original;
    mock.closeAllConnections();
    mock.close();
    await loader.uninstallExtension(info.id);
  }
}, 30_000);

it.each([
  { endpoint: "https://example.test", expected: { endpoint: "https://example.test" } },
  { endpoint: "https://example.test/?signature=private", expected: undefined },
])("omits secrets, private fields, and signed endpoints from player URL state", async ({
  endpoint,
  expected,
}) => {
  const [factory] = withRecordedSources(
    [],
    [
      {
        apiVersion: 1,
        extensionId: "test",
        id: "redaction",
        displayName: "Redaction",
        description: "Test source",
        fields: [
          { id: "endpoint", label: "Endpoint", urlPersistence: "origin" },
          { id: "token", label: "Token", secret: true, urlPersistence: { validate: () => true } },
          { id: "internal", label: "Internal" },
        ],
        workerSource: `exports.createSource = () => ({
          ${metadata},
          async *messageIterator() {},
          async getBackfillMessages() { return []; }
        });`,
      },
    ],
  );
  const original = globalThis.Worker;
  globalThis.Worker = jest.fn(channel) as unknown as typeof Worker;
  const player = factory!.initialize({
    params: { endpoint, token: "secret", internal: "private" },
    metricsCollector: new NoopMetricsCollector(),
  }) as IterablePlayer;
  try {
    const state = await new Promise<PlayerState>((resolve) => {
      player.setListener(async (value) => {
        if (value.presence === PlayerPresence.PRESENT) {
          resolve(value);
        }
      });
    });
    expect(state.urlState?.parameters).toEqual(expected);
  } finally {
    player.close();
    await player.isClosed;
    globalThis.Worker = original;
  }
});

it("forwards explicitly safe recorded-source errors and masks other details", async () => {
  for (const [name, expected] of [
    ["RecordedSourceError", "Range service returned HTTP 403"],
    ["Error", "Recorded source initialization failed"],
  ]) {
    const source = loadRecordedSource(
      `exports.createSource = () => ({
        async initialize() {
          throw Object.assign(new Error("Range service returned HTTP 403"), { name: "${name}" });
        },
      })`,
      {},
    );
    await expect(new RecordedSourceAdapter(source).initialize()).rejects.toThrow(expected);
  }
});

it("rejects incompatible versions and duplicate IDs without publishing partial registrations", () => {
  const info = ExtensionBuilder.extensionInfo();
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  const register =
    'ctx.registerRecordedSource({apiVersion:1,id:"test",displayName:"Test",fields:[],workerSource:"exports.createSource = () => ({})"});';
  for (const body of [register.replace("apiVersion:1", "apiVersion:2"), register + register]) {
    expect(
      buildContributionPoints(info, "module.exports.activate = ctx => {" + body + "}")
        .recordedSources,
    ).toBeUndefined();
  }
  expect(error).toHaveBeenCalledTimes(2);
  error.mockRestore();
});

const metadata = "async initialize(){return {start:{sec:0,nsec:0},end:{sec:1,nsec:0},topics:[]}}";
const topics = new Map([["/left", { topic: "/left" }]]);
it("cancels a pending plugin request on end without aborting another cursor", async () => {
  const worker = channel();
  const session = new RecordedSession(
    `exports.createSource=()=>({
 ${metadata},
 async *messageIterator({signal}){
 globalThis.onRecordedStart();
 await new Promise(resolve=>signal.addEventListener("abort",()=>{globalThis.onRecordedAbort();resolve();}));
 },
 async terminate(){}
 })`,
    {},
    () => worker as unknown as Worker,
  );
  const aborted = signal();
  const spy = jest.fn(() => {
    aborted.resolve();
  });
  const ready = signal();
  let started = 0;
  Object.assign(globalThis, {
    onRecordedAbort: spy,
    onRecordedStart: () => {
      if (++started === 2) {
        ready.resolve();
      }
    },
  });
  try {
    await session.initialize();
    const first = session.getMessageCursor({ topics });
    const second = session.getMessageCursor({ topics });
    const a = first.next();
    const b = second.next();
    await ready;
    await first.end();
    await aborted;
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await a).toBeUndefined();
    await second.end();
    expect(await b).toBeUndefined();
  } finally {
    await session.terminate();
    Reflect.deleteProperty(globalThis, "onRecordedAbort");
    Reflect.deleteProperty(globalThis, "onRecordedStart");
  }
});

it("bounds a stuck termination after worker failure", async () => {
  const worker = channel();
  const session = new RecordedSession(
    `exports.createSource=()=>({
 ${metadata}, terminate(){return new Promise(()=>{});}
 })`,
    {},
    () => worker as unknown as Worker,
  );
  await session.initialize();
  worker.dispatchEvent(new Event("error"));
  await session.terminate();
  expect(worker.terminate).toHaveBeenCalled();
});

it("rejects a pending initialization on failure and refuses to reuse a closed session", async () => {
  const worker = channel();
  const session = new RecordedSession(
    "exports.createSource=()=>({initialize(){return new Promise(()=>{});},async terminate(){}})",
    {},
    () => worker as unknown as Worker,
  );
  const pending = session.initialize();
  worker.dispatchEvent(new Event("error"));
  await expect(pending).rejects.toThrow("worker failed");
  await session.terminate();
  await expect(session.initialize()).rejects.toThrow("already used");
});

it("discards aborted backfill, copies shared buffers and rejects out-of-range data", async () => {
  const event = {
    topic: "/left",
    schemaName: "a",
    message: new Uint8Array([5]),
    sizeInBytes: 1,
    receiveTime: { sec: 1, nsec: 0 },
  };
  const controller = new AbortController();
  const plugin = new RecordedSourceAdapter({
    async initialize() {
      throw new Error("private");
    },
    async *messageIterator() {
      yield event;
    },
    async getBackfillMessages() {
      controller.abort();
      return [event];
    },
    async terminate() {},
  });
  await expect(plugin.initialize()).rejects.toThrow("Recorded source initialization failed");
  const time = { sec: 0, nsec: 0 };
  expect(
    await plugin.getBackfillMessages({ topics, time, abortSignal: controller.signal }),
  ).toEqual([]);
  await expect(plugin.messageIterator({ topics, end: time }).next()).rejects.toThrow(
    "iteration failed",
  );
  const iter = plugin.messageIterator({ topics });
  const result = await iter.next();
  expect(result.value).toMatchObject({ msgEvent: { message: new Uint8Array([5]) } });
  event.message[0] = 0;
  expect(result.value).toMatchObject({ msgEvent: { message: new Uint8Array([5]) } });
  expect((await iter.next()).done).toBe(true);
  expect((await plugin.messageIterator({ topics: new Map() }).next()).done).toBe(true);
});
