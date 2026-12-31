// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { ChildProcess, spawn } from "child_process";
import { once } from "events";
import path from "path";

import {
  MAX_JPEG_GOP_BYTES,
  MAX_JPEG_GOP_PACKETS,
  MAX_JPEG_OUTPUT_BYTES,
  type JpegCodec,
} from "@lichtblick/suite-base/src/players/IterablePlayer/Record/jpegDecodeTypes";

// Wire protocol of the `vdecoder` service (see videoDecoder/decoder/vdecoder.cpp).
const HEADER = 25;
const OPEN = 1;
const PACKET = 2;
const RESET = 3;
const FLUSH = 4;
const CLOSE = 5;
const FRAME = 0;
const ERROR = 1;
const DONE = 2;
const MAX_REQUESTS = 2;
const TIMEOUT_MS = 60_000;

type Request = {
  stream: number;
  child: ChildProcess;
  results: (Uint8Array | undefined)[];
  bytes: number;
  failure?: string;
  resolve: (value: Uint8Array[]) => void;
  reject: (error: Error) => void;
  /** Id of the FLUSH whose DONE ends this request. */
  flushId: bigint;
  timer: NodeJS.Timeout;
};

/** Persistent, bounded native decoder. A single long-lived `vdecoder` process hosts an
 * independent libavcodec context per request. Same contract as `IterableJpegDecoder`: results
 * are indexed by input packet and any missing, damaged or ambiguous frame rejects the whole
 * request. No state or last-frame fallback survives a request. */
export class PersistentJpegDecoder {
  readonly #requests = new Map<string, Request>(); // by request id
  readonly #byStream = new Map<number, Request>();
  #child?: ChildProcess;
  #buffer: Buffer = Buffer.alloc(0);
  #nextStream = 1;

  public constructor(private readonly directory: string) {
    if (!path.isAbsolute(directory)) {
      throw new Error("JPEG decoder directory must be absolute");
    }
  }

  public static executable(directory: string): string {
    return path.join(directory, process.platform === "win32" ? "vdecoder.exe" : "vdecoder");
  }

  #process(): ChildProcess {
    if (this.#child && this.#child.exitCode == undefined && !this.#child.killed) {
      return this.#child;
    }
    this.#buffer = Buffer.alloc(0);
    const child = spawn(PersistentJpegDecoder.executable(this.directory), [], {
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    child.stdin?.on("error", () => {
      /* Process exit is reported by the close handler. */
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      this.#onData(chunk);
    });
    child.on("error", () => {
      this.#failAll(child, "Native JPEG decoder failed to start");
    });
    child.on("close", () => {
      this.#failAll(child, "Native JPEG decoder exited unexpectedly");
    });
    this.#child = child;
    return child;
  }

  #failAll(child: ChildProcess, message: string): void {
    if (this.#child === child) {
      this.#child = undefined;
    }
    for (const request of [...this.#requests.values()]) {
      if (request.child === child) {
        this.#finish(request, new Error(message));
      }
    }
  }

  #finish(request: Request, error?: Error): void {
    clearTimeout(request.timer);
    this.#byStream.delete(request.stream);
    for (const [id, value] of this.#requests) {
      if (value === request) {
        this.#requests.delete(id);
      }
    }
    if (error) {
      request.reject(error);
      return;
    }
    const results: Uint8Array[] = [];
    for (const [index, jpeg] of request.results.entries()) {
      if (!jpeg) {
        request.reject(new Error(`Native JPEG decode produced no frame for packet ${index}`));
        return;
      }
      results.push(jpeg);
    }
    request.resolve(results);
  }

  #onData(chunk: Buffer): void {
    this.#buffer = this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk]);
    for (;;) {
      if (this.#buffer.length < HEADER) {
        return;
      }
      const length = this.#buffer.readUInt32LE(21);
      if (length > MAX_JPEG_OUTPUT_BYTES) {
        this.#child?.kill("SIGKILL");
        return;
      }
      if (this.#buffer.length < HEADER + length) {
        return;
      }
      const status = this.#buffer.readUInt8(0);
      const stream = this.#buffer.readUInt32LE(1);
      const id = this.#buffer.readBigUInt64LE(5);
      const payload = Buffer.from(this.#buffer.subarray(HEADER, HEADER + length));
      this.#buffer = this.#buffer.subarray(HEADER + length);
      this.#dispatch(status, stream, id, payload);
    }
  }

  #dispatch(status: number, stream: number, id: bigint, payload: Buffer): void {
    const request = this.#byStream.get(stream);
    if (!request) {
      return; // Output of a canceled/finished request.
    }
    if (status === FRAME) {
      const index = Number(id);
      if (
        id >= BigInt(request.results.length) ||
        request.results[index] ||
        payload.length < 4 ||
        payload.readUInt16BE(0) !== 0xffd8 ||
        payload.readUInt16BE(payload.length - 2) !== 0xffd9
      ) {
        request.failure ??= "Invalid JPEG response image";
        return;
      }
      request.bytes += payload.length;
      if (request.bytes > MAX_JPEG_OUTPUT_BYTES) {
        request.failure ??= "JPEG decoder output exceeds limit";
        return;
      }
      request.results[index] = new Uint8Array(payload);
    } else if (status === ERROR) {
      request.failure ??= `Native JPEG decoder: ${payload.toString("utf8")}`;
    } else if (status === DONE && id === request.flushId) {
      this.#send(CLOSE, request.stream, 0n, 0n);
      this.#finish(request, request.failure ? new Error(request.failure) : undefined);
    }
  }

  #frame(type: number, stream: number, id: bigint, ts: bigint, payload?: Uint8Array): Buffer {
    const head = Buffer.alloc(HEADER);
    head.writeUInt8(type, 0);
    head.writeUInt32LE(stream, 1);
    head.writeBigUInt64LE(id, 5);
    head.writeBigInt64LE(ts, 13);
    head.writeUInt32LE(payload?.length ?? 0, 21);
    return payload ? Buffer.concat([head, payload]) : head;
  }

  #send(
    type: number,
    stream: number,
    id: bigint,
    ts: bigint,
    payload?: Uint8Array,
  ): Promise<void> | undefined {
    const stdin = this.#child?.stdin;
    if (!stdin || stdin.destroyed) {
      return undefined;
    }
    // A false return means the pipe is full: that is the service's backpressure.
    return stdin.write(this.#frame(type, stream, id, ts, payload))
      ? undefined
      : once(stdin, "drain").then(() => undefined);
  }

  public async decode(id: string, codec: JpegCodec, packets: Uint8Array[]): Promise<Uint8Array[]> {
    if (
      typeof id !== "string" ||
      !/^[a-f0-9-]{36}$/i.test(id) ||
      this.#requests.has(id) ||
      this.#requests.size >= MAX_REQUESTS ||
      (codec !== "h264" && codec !== "hevc") ||
      !Array.isArray(packets) ||
      packets.length === 0 ||
      packets.length > MAX_JPEG_GOP_PACKETS
    ) {
      throw new Error("Invalid or busy JPEG decoder request");
    }
    let bytes = 0;
    for (const packet of packets) {
      if (!(packet instanceof Uint8Array) || packet.length === 0) {
        throw new Error("Invalid JPEG decoder packet");
      }
      bytes += packet.length;
      if (bytes > MAX_JPEG_GOP_BYTES) {
        throw new Error("JPEG decoder input exceeds limit");
      }
    }
    const child = this.#process();
    const stream = this.#nextStream++;
    const flushId = BigInt(packets.length);
    const result = new Promise<Uint8Array[]>((resolve, reject) => {
      const request: Request = {
        stream,
        child,
        results: new Array<Uint8Array | undefined>(packets.length).fill(undefined),
        bytes: 0,
        resolve,
        reject,
        flushId,
        timer: setTimeout(() => {
          this.cancel(id);
        }, TIMEOUT_MS),
      };
      this.#requests.set(id, request);
      this.#byStream.set(stream, request);
    });
    // Attach a handler immediately so rejections during the writes below are never unhandled.
    result.catch(() => undefined);
    const request = this.#byStream.get(stream)!;
    try {
      await this.#send(OPEN, stream, 0n, 0n, Buffer.from(`${codec};queue=${MAX_JPEG_GOP_PACKETS}`));
      for (const [index, packet] of packets.entries()) {
        if (!this.#byStream.has(stream)) {
          break; // Canceled or failed while writing.
        }
        await this.#send(PACKET, stream, BigInt(index), BigInt(index), packet);
      }
      await this.#send(FLUSH, stream, flushId, 0n);
    } catch {
      this.#finish(request, new Error("Native JPEG decode failed or was canceled"));
    }
    return await result;
  }

  public cancel(id: string): void {
    const request = this.#requests.get(id);
    if (!request) {
      return;
    }
    // RESET drops queued and in-flight work inside the service; CLOSE frees the context.
    void this.#send(RESET, request.stream, 0n, 0n);
    void this.#send(CLOSE, request.stream, 0n, 0n);
    this.#finish(request, new Error("Native JPEG decode failed or was canceled"));
  }

  /** Cancels all requests and stops the process. A later `decode` starts a fresh process. */
  public close(): void {
    for (const id of [...this.#requests.keys()]) {
      this.cancel(id);
    }
    this.#child?.stdin?.end();
    this.#child?.kill("SIGKILL");
    this.#child = undefined;
  }
}
