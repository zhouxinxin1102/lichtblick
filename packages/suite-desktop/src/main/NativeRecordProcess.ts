// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { spawn } from "child_process";
import { randomUUID } from "crypto";
import { closeSync, fstatSync, read } from "fs";
import path from "path";
import { promisify } from "util";

import { createSlot } from "./sharedSlot";
import { loadReader, readSlot, type RecordSlot } from "../common/recordSlot";

const readAt = promisify(read);

// One outstanding reply per process. A history query can share the transport
// with playback but never moves the playback cursor.
export class NativeRecordProcess {
  readonly #slot?: number;
  readonly #descriptor?: RecordSlot;
  readonly #child;
  readonly #stream: AsyncIterator<Buffer>;
  #tail: Promise<void> = Promise.resolve();
  #closed = false;
  #remaining: Buffer = Buffer.alloc(0);
  #queued = 0;
  #sharedBytes = 0;
  #lease?: { token: string; size: number; release: () => void };
  #direct = true;

  // Acknowledgements are bound to a single request, including after seek.
  public async release(
    token: string,
    result: "read" | "fallback",
  ): Promise<Uint8Array | undefined> {
    const lease = this.#lease;
    if (typeof token !== "string" || lease?.token !== token || !this.#descriptor) {
      throw new Error("Expired Record slot");
    }
    try {
      if (result === "fallback") {
        this.#direct = false;
        return await this.#snapshotSlot(lease.size);
      }
      return undefined;
    } finally {
      lease.release();
    }
  }

  async #snapshotSlot(size: number): Promise<Buffer> {
    if (this.#descriptor?.kind === "windows") {
      const packet = await readSlot(this.#descriptor, size);
      return Buffer.from(packet.buffer);
    }
    if (this.#slot == undefined) {
      throw new Error("Unexpected native shared packet");
    }
    const packet = Buffer.allocUnsafeSlow(size);
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await readAt(this.#slot, packet, offset, size - offset, offset);
      if (bytesRead === 0 || this.#child.killed) {
        throw new Error("Incomplete native shared packet");
      }
      offset += bytesRead;
    }
    return packet;
  }

  public getSharedBytes(): number {
    return this.#sharedBytes;
  }
  #snapshot?: { token: string; packet: Uint8Array; start: number };

  // Keep only the most recent playback batch. A seek or eviction makes an old
  // token a cache miss, never an alias into a newly written shared slot.
  public retain(packet: Uint8Array): string | undefined {
    this.#snapshot = undefined;
    if (this.#closed || packet.length < 4 || packet.length > 16 * 1024 * 1024) {
      return undefined;
    }
    const start =
      4 + new DataView(packet.buffer, packet.byteOffset, packet.length).getUint32(0, true);
    if (packet.length - start < 4096) {
      return undefined;
    }
    const token = randomUUID();
    this.#snapshot = { token, packet, start };
    return token;
  }

  public resolve(token: string, offset: number, length: number): Uint8Array | undefined {
    const snapshot = this.#snapshot;
    if (
      typeof token !== "string" ||
      snapshot?.token !== token ||
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(length) ||
      length <= 0 ||
      offset < snapshot.start ||
      offset + length > snapshot.packet.length
    ) {
      return undefined;
    }
    return snapshot.packet.subarray(offset, offset + length);
  }

  public constructor(executable: string, files: string[]) {
    if (process.platform === "linux" && process.env.LICHTBLICK_RECORD_TRANSPORT !== "pipe") {
      this.#slot = createSlot();
      if (this.#slot != undefined) {
        const { dev, ino } = fstatSync(this.#slot);
        this.#descriptor = { kind: "linux", pid: process.pid, fd: this.#slot, dev, ino };
      }
    } else if (process.platform === "win32" && process.env.LICHTBLICK_RECORD_TRANSPORT !== "pipe") {
      const addon = path.join(path.dirname(executable), "record_slot.node");
      try {
        loadReader(addon);
        this.#descriptor = { kind: "windows", name: "Local\\lichtblick-" + randomUUID(), addon };
      } catch {
        // Old installations without the Node-API reader still use stdout.
      }
    }
    try {
      this.#child = spawn(executable, files, {
        stdio: ["pipe", "pipe", "ignore", this.#slot ?? "ignore"],
        env: {
          ...process.env,
          LICHTBLICK_RECORD_SLOT:
            this.#descriptor?.kind === "windows"
              ? this.#descriptor.name
              : this.#slot == undefined
                ? ""
                : "v1",
        },
        windowsHide: true,
      });
    } catch (error) {
      if (this.#slot != undefined) {
        closeSync(this.#slot);
      }
      throw error;
    }
    this.#stream = this.#child.stdout![Symbol.asyncIterator]();
    this.#child.on("error", () => {
      this.close();
    });
    this.#child.stdin!.on("error", () => {
      this.close();
    });
  }
  async #read(size: number): Promise<Buffer> {
    const out = Buffer.allocUnsafeSlow(size);
    let offset = 0;
    while (offset < size) {
      if (this.#remaining.length === 0) {
        const chunk = await this.#stream.next();
        if (chunk.done === true) {
          throw new Error("Native Record decoder exited");
        }
        this.#remaining = chunk.value;
      }
      const used = this.#remaining.copy(out, offset);
      this.#remaining = this.#remaining.subarray(used);
      offset += used;
    }
    return out;
  }
  public async request(
    command?: string,
    offer?: (slot: RecordSlot, size: number, token: string) => void,
  ): Promise<Uint8Array> {
    let acknowledged: Promise<void> | undefined;
    if (this.#closed || this.#queued >= 32) {
      throw new Error("Record session closed or overloaded");
    }
    ++this.#queued;
    const task = this.#tail.then(async () => {
      if (this.#closed) {
        throw new Error("Record session closed");
      }
      const timer = setTimeout(() => {
        this.close();
      }, 120000);
      try {
        if (command != undefined) {
          this.#child.stdin!.write(command + "\n");
        }
        const header = (await this.#read(4)).readUInt32LE();
        const size = header & 0x7fffffff;
        if (size < 4 || size > 128 * 1024 * 1024) {
          throw new Error("Invalid native response");
        }
        if (header === size) {
          return await this.#read(size);
        }
        this.#sharedBytes += size;
        if (offer && this.#descriptor && this.#direct) {
          const token = randomUUID();
          acknowledged = new Promise<void>((resolve) => {
            const timeout = setTimeout(() => {
              this.close();
            }, 30000);
            this.#lease = {
              token,
              size,
              release: () => {
                clearTimeout(timeout);
                this.#lease = undefined;
                resolve();
              },
            };
          });
          this.#snapshot = undefined;
          offer(this.#descriptor, size, token);
          return Buffer.alloc(0);
        }
        return await this.#snapshotSlot(size);
      } finally {
        clearTimeout(timer);
      }
    });
    this.#tail = task.then(
      async () => {
        await acknowledged;
      },
      () => {
        this.close();
      },
    );
    try {
      return await task;
    } finally {
      --this.#queued;
    }
  }
  public close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#lease?.release();
    this.#snapshot = undefined;
    const slot = this.#slot;
    if (slot != undefined) {
      // Never recycle a descriptor during an outstanding positional read.
      void this.#tail.then(() => {
        closeSync(slot);
      });
    }
    this.#child.kill();
    this.#child.stdout!.destroy();
  }
}
