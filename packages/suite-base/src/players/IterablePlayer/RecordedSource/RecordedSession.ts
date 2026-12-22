// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Immutable, MessageEvent } from "@lichtblick/suite";

import {
  GetBackfillMessagesArgs,
  Initialization,
  IMessageCursor,
  MessageIteratorArgs,
  IteratorResult,
} from "../IIterableSource";
import { WorkerSerializedIterableSource } from "../WorkerSerializedIterableSource";

// Comlink requests can stay pending after a worker crash. Release waiters immediately,
// and let the guest clean up for at most one second before terminating its worker.
export class RecordedSession extends WorkerSerializedIterableSource {
  readonly #lifetime = new AbortController();
  #shutdown?: Promise<void>;
  #started = false;
  public constructor(
    workerSource: string,
    params: Record<string, string | undefined>,
    createWorker: () => Worker,
  ) {
    super({
      shutdownTimeoutMs: 1000,
      initArgs: { workerSource, params },
      initWorker: () => {
        const worker = createWorker();
        const fail = () => {
          this.#lifetime.abort(new Error("Recorded source worker failed"));
          void this.terminate();
        };
        worker.addEventListener("error", fail);
        worker.addEventListener("messageerror", fail);
        return worker;
      },
    });
  }
  async #wait<T>(work: Promise<T>, abort?: AbortSignal): Promise<T> {
    const signal = abort ? AbortSignal.any([abort, this.#lifetime.signal]) : this.#lifetime.signal;
    return await new Promise<T>((resolve, reject) => {
      const stop = () => {
        reject(
          signal.reason instanceof Error ? signal.reason : new Error("Recorded request canceled"),
        );
      };
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) {
        stop();
      }
      work.then(
        (value) => {
          signal.removeEventListener("abort", stop);
          resolve(value);
        },
        (err: unknown) => {
          signal.removeEventListener("abort", stop);
          reject(err instanceof Error ? err : new Error("Recorded request failed"));
        },
      );
    });
  }
  public override async initialize(): Promise<Initialization> {
    if (this.#started || this.#lifetime.signal.aborted) {
      throw new Error("Recorded session already used");
    }
    this.#started = true;
    try {
      return await this.#wait(super.initialize());
    } catch (error) {
      void this.terminate();
      throw error;
    }
  }
  public override async getBackfillMessages(
    args: GetBackfillMessagesArgs,
  ): Promise<MessageEvent<Uint8Array>[]> {
    if (isCanceled(args.abortSignal)) {
      return [];
    }
    try {
      return await this.#wait(super.getBackfillMessages(args), args.abortSignal);
    } catch (error) {
      if (isCanceled(args.abortSignal)) {
        return [];
      }
      throw error;
    }
  }
  public override getMessageCursor(
    args: Immutable<MessageIteratorArgs>,
  ): IMessageCursor<Uint8Array> {
    const controller = new AbortController();
    const abort = args.abort ? AbortSignal.any([args.abort, controller.signal]) : controller.signal;
    const cursor = super.getMessageCursor({ ...args, abort });
    const read = async <T>(run: () => Promise<T>) => {
      if (isCanceled(abort)) {
        return undefined;
      }
      try {
        return await this.#wait(run(), abort);
      } catch (error) {
        if (isCanceled(abort)) {
          return undefined;
        }
        throw error;
      }
    };
    return {
      next: async () => await read(async () => await cursor.next()),
      nextBatch: async (ms) => await read(async () => await cursor.nextBatch(ms)),
      readUntil: async (end) => await read(async () => await cursor.readUntil(end)),
      end: async () => {
        if (controller.signal.aborted) {
          return;
        }
        controller.abort();
        // An uncooperative iterator must not block other cursors or playback.
        void cursor.end().catch(() => undefined);
      },
    };
  }
  public override async *messageIterator(
    args: MessageIteratorArgs,
  ): AsyncIterableIterator<Readonly<IteratorResult<Uint8Array>>> {
    for await (const entry of super.messageIterator(args)) {
      if (this.#lifetime.signal.aborted || args.abort?.aborted === true) {
        return;
      }
      yield entry;
    }
  }
  public override async terminate(): Promise<void> {
    this.#shutdown ??= this.#dispose();
    await this.#shutdown;
  }
  async #dispose(): Promise<void> {
    this.#lifetime.abort();
    await super.terminate().catch(() => undefined);
  }
}

function isCanceled(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}
