// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Semaphore } from "async-mutex";

import { canonicalVideoCodec, H264, H264NaluType, H265, VideoCodec } from "@lichtblick/den/video";
import Logger from "@lichtblick/log";
import { parseChannel } from "@lichtblick/mcap-support";
import { compare, fromNanoSec, toNanoSec, Time } from "@lichtblick/rostime";
import { MessageEvent } from "@lichtblick/suite";
import type { TopicSelection } from "@lichtblick/suite-base/players/types";
import { COMPRESSED_VIDEO_DATATYPES } from "@lichtblick/suite-base/util/foxgloveSchemas";

import type {
  GetBackfillMessagesArgs,
  Initialization,
  ISerializedIterableSource,
  IteratorResult,
  MessageIteratorArgs,
} from "../IIterableSource";
import {
  MAX_JPEG_GOP_BYTES,
  MAX_JPEG_GOP_PACKETS,
  MAX_JPEG_OUTPUT_BYTES,
  type JpegCodec,
  type JpegDecodeBridge,
} from "./jpegDecodeTypes";

const log = Logger.getLogger(__filename);
const JPEG_SCHEMA = "sensor_msgs/CompressedImage";
const JPEG_FORMAT_BYTES = new TextEncoder().encode("jpeg");
const textEncoder = new TextEncoder();
const schemaData = textEncoder.encode(
  [
    "std_msgs/Header header",
    "string format",
    "uint8[] data",
    "================================================================================",
    "MSG: std_msgs/Header",
    "uint32 seq",
    "time stamp",
    "string frame_id",
  ].join("\n"),
);
const CACHE_BYTES = 64 * 1024 * 1024;
type Event = MessageEvent<Uint8Array>;
type Video = {
  data: Uint8Array;
  codec: JpegCodec;
  timestamp: Time;
  frameId: string;
  keyframe: boolean;
};
type Camera = {
  rawTopic: string;
  jpegTopic: string;
  deserialize: (data: ArrayBufferView) => unknown;
  connectionId: number;
};
type CacheValue = { jpeg: Uint8Array; raw: Uint8Array; size: number };

function key(event: Event): string {
  return `${event.topic.length}:${event.topic}:${event.receiveTime.sec}:${event.receiveTime.nsec}`;
}

function videoMessage(event: Event, camera: Camera): Video {
  const value = camera.deserialize(event.message) as {
    data?: unknown;
    format?: unknown;
    timestamp?: Time;
    frame_id?: string;
    header?: { frame_id?: string; timestamp_sec?: number };
    measurement_time?: number;
  };
  if (!(value.data instanceof Uint8Array) || typeof value.format !== "string") {
    throw new Error("Unsupported compressed camera message");
  }
  const format = value.format.toLowerCase();
  const codec = canonicalVideoCodec(format);
  if (!codec) {
    throw new Error("Unsupported camera codec (expected H.264 or H.265)");
  }
  const data =
    codec === VideoCodec.H265
      ? H265.ToAnnexB(value.data)
      : H264.IsAnnexB(value.data)
        ? value.data
        : undefined;
  if (!data || data.length === 0) {
    throw new Error("Expected an Annex B camera access unit");
  }
  // Start only at closed IDR access points with in-band configuration. CRA/open-GOP and
  // separate parameter-set messages cannot safely be treated as independent reset points.
  const keyframe =
    codec === VideoCodec.H264
      ? H264.GetFirstNALUOfType(data, H264NaluType.IDR) != undefined
      : H265.IsIdr(data);
  let timestamp = value.timestamp ?? event.receiveTime;
  const seconds = value.measurement_time ?? value.header?.timestamp_sec;
  if (!value.timestamp && seconds != undefined && Number.isFinite(seconds) && seconds >= 0) {
    const whole = Math.floor(seconds);
    timestamp = fromNanoSec(
      BigInt(whole) * 1_000_000_000n + BigInt(Math.round((seconds - whole) * 1e9)),
    );
  }
  if (
    !Number.isSafeInteger(timestamp.sec) ||
    !Number.isInteger(timestamp.nsec) ||
    timestamp.sec < 0 ||
    timestamp.nsec < 0 ||
    timestamp.nsec >= 1e9
  ) {
    throw new Error("Invalid camera timestamp");
  }
  return {
    data,
    codec: codec === VideoCodec.H264 ? "h264" : "hevc",
    keyframe,
    timestamp,
    frameId: value.frame_id ?? value.header?.frame_id ?? "",
  };
}

function encodeJpeg(event: Event, camera: Camera, video: Video, jpeg: Uint8Array): Event {
  const frameId = textEncoder.encode(video.frameId);
  const message = new Uint8Array(
    12 + 4 + frameId.length + 4 + JPEG_FORMAT_BYTES.length + 4 + jpeg.length,
  );
  const view = new DataView(message.buffer);
  let offset = 0;
  const writeString = (bytes: Uint8Array) => {
    view.setUint32(offset, bytes.length, true);
    offset += 4;
    message.set(bytes, offset);
    offset += bytes.length;
  };
  view.setUint32(offset, 0, true); // header.seq
  offset += 4;
  view.setUint32(offset, video.timestamp.sec, true); // stamp.secs
  offset += 4;
  view.setUint32(offset, video.timestamp.nsec, true); // stamp.nsecs
  offset += 4;
  writeString(frameId);
  writeString(JPEG_FORMAT_BYTES);
  view.setUint32(offset, jpeg.length, true); // data
  offset += 4;
  message.set(jpeg, offset);
  return {
    ...event,
    topic: camera.jpegTopic,
    schemaName: JPEG_SCHEMA,
    message,
    sizeInBytes: message.length,
  };
}

/** Optional Desktop-only decoration of the existing serialized Record source. The raw topic and
 * its schema remain untouched. Only subscriptions to a generated /jpeg topic invoke decoding. */
export class JpegRecordSource implements ISerializedIterableSource {
  public readonly sourceType = "serialized";
  readonly #session = new AbortController();
  readonly #byJpeg = new Map<string, Camera>();
  readonly #byRaw = new Map<string, Camera>();
  readonly #cache = new Map<string, CacheValue>();
  #cacheBytes = 0;
  readonly #decodeSlot = new Semaphore(1);

  public constructor(
    private readonly source: ISerializedIterableSource,
    private readonly bridge: JpegDecodeBridge,
  ) {}

  public async initialize(): Promise<Initialization> {
    const init = await this.source.initialize();
    const names = new Set(init.topics.map((topic) => topic.name));
    const topics = [...init.topics];
    const topicStats = new Map(init.topicStats);
    const publishersByTopic = new Map(init.publishersByTopic);
    const datatypes = new Map(init.datatypes);
    const alerts = [...init.alerts];
    for (const [index, topic] of init.topics.entries()) {
      // Apollo compressed images are also commonly used for encoded camera access units.
      if (
        !topic.schemaName ||
        !(
          COMPRESSED_VIDEO_DATATYPES.has(topic.schemaName) ||
          topic.schemaName === "apollo.drivers.CompressedImage"
        ) ||
        !topic.messageEncoding ||
        !topic.schemaEncoding ||
        !topic.schemaData
      ) {
        continue;
      }
      const jpegTopic = topic.name + "/jpeg";
      if (names.has(jpegTopic)) {
        alerts.push({
          severity: "warn",
          message: "Native JPEG topic already exists: " + jpegTopic,
        });
        continue;
      }
      const { deserialize } = parseChannel({
        messageEncoding: topic.messageEncoding,
        schema: {
          name: topic.schemaName,
          encoding: topic.schemaEncoding,
          data: topic.schemaData,
        },
      });
      const camera = {
        rawTopic: topic.name,
        jpegTopic,
        deserialize,
        connectionId: init.topics.length + index,
      };
      this.#byJpeg.set(jpegTopic, camera);
      this.#byRaw.set(topic.name, camera);
      topics.push({
        name: jpegTopic,
        schemaName: JPEG_SCHEMA,
        messageEncoding: "ros1",
        schemaEncoding: "ros1msg",
        schemaData,
      });
      const stats = init.topicStats.get(topic.name);
      if (stats) {
        topicStats.set(jpegTopic, stats);
      }
      publishersByTopic.set(jpegTopic, new Set(["Desktop JPEG decoder"]));
    }
    if (this.#byJpeg.size > 0) {
      const parsed = parseChannel({
        messageEncoding: "ros1",
        schema: { name: JPEG_SCHEMA, encoding: "ros1msg", data: schemaData },
      });
      for (const [name, definition] of parsed.datatypes) {
        if (!datatypes.has(name)) {
          datatypes.set(name, definition);
        }
      }
    }
    return {
      ...init,
      topics,
      topicStats,
      publishersByTopic,
      datatypes,
      alerts,
    };
  }

  #signal(signal?: AbortSignal): AbortSignal {
    return signal ? AbortSignal.any([signal, this.#session.signal]) : this.#session.signal;
  }

  #topics(selection: TopicSelection): TopicSelection {
    const result: TopicSelection = new Map();
    for (const [name, sub] of selection) {
      const camera = this.#byJpeg.get(name);
      if (camera) {
        // Decoder needs the complete encoded bytes, even if a panel requests sliced fields.
        result.set(camera.rawTopic, { topic: camera.rawTopic });
      } else if (!result.has(name)) {
        result.set(name, sub);
      }
    }
    return result;
  }

  #cached(event: Event): Uint8Array | undefined {
    const id = key(event);
    const value = this.#cache.get(id);
    if (
      value &&
      value.raw.length === event.message.length &&
      value.raw.every((byte, i) => byte === event.message[i])
    ) {
      this.#cache.delete(id);
      this.#cache.set(id, value);
      return value.jpeg;
    }
    return undefined;
  }

  #remember(event: Event, jpeg: Uint8Array): void {
    const id = key(event);
    const previous = this.#cache.get(id);
    if (previous) {
      this.#cacheBytes -= previous.size;
      this.#cache.delete(id);
    }
    const size = jpeg.length + event.message.length;
    if (size > CACHE_BYTES) {
      return;
    }
    while (this.#cacheBytes + size > CACHE_BYTES && this.#cache.size > 0) {
      const oldest = this.#cache.keys().next().value!;
      this.#cacheBytes -= this.#cache.get(oldest)!.size;
      this.#cache.delete(oldest);
    }
    this.#cache.set(id, { jpeg, raw: event.message.slice(), size });
    this.#cacheBytes += size;
  }

  async #jpegFor(target: Event, camera: Camera, signal: AbortSignal): Promise<Event> {
    const targetVideo = videoMessage(target, camera);
    // One GOP decode at a time per source (playback and preload can overlap).
    return await this.#decodeSlot.runExclusive(async () => {
      signal.throwIfAborted();
      const cached = this.#cached(target);
      if (cached) {
        return encodeJpeg(target, camera, targetVideo, cached);
      }
      const topics = new Map([[camera.rawTopic, { topic: camera.rawTopic }]]);
      // Seek backwards to a usable IDR using the existing source's indexed backfill.
      let first = target;
      let firstVideo = targetVideo;
      let count = 1;
      while (!firstVideo.keyframe) {
        signal.throwIfAborted();
        const previous = toNanoSec(first.receiveTime) - 1n;
        if (previous < 0n || count++ >= MAX_JPEG_GOP_PACKETS) {
          throw new Error("No closed IDR within JPEG decoder budget");
        }
        const [candidate] = await this.source.getBackfillMessages({
          topics,
          time: fromNanoSec(previous),
          abortSignal: signal,
        });
        if (!candidate || compare(candidate.receiveTime, first.receiveTime) >= 0) {
          throw new Error("No preceding closed IDR");
        }
        first = candidate;
        firstVideo = videoMessage(first, camera);
        if (firstVideo.codec !== targetVideo.codec) {
          throw new Error("Codec changed before target frame");
        }
      }
      // Read through the next IDR (excluded). Decoding the complete GOP handles delayed
      // output and lets subsequent reads/seek reuse the images without repeated replay.
      const events: Event[] = [];
      const packets: Uint8Array[] = [];
      let bytes = 0;
      let serializedBytes = 0;
      let previous: Time | undefined;
      let hasTarget = false;
      for await (const item of this.source.messageIterator({
        topics,
        start: first.receiveTime,
        consumptionType: "partial",
        abort: signal,
      })) {
        signal.throwIfAborted();
        if (item.type !== "message-event") {
          if (item.type === "alert") {
            throw new Error("Cannot read camera GOP");
          }
          continue;
        }
        const event = item.msgEvent;
        const video = videoMessage(event, camera);
        if (events.length > 0 && video.keyframe) {
          break;
        }
        if (
          video.codec !== targetVideo.codec ||
          (previous && compare(previous, event.receiveTime) >= 0)
        ) {
          throw new Error("Ambiguous camera packet ordering");
        }
        previous = event.receiveTime;
        bytes += video.data.length;
        serializedBytes += event.message.length;
        if (
          events.length >= MAX_JPEG_GOP_PACKETS ||
          bytes > MAX_JPEG_GOP_BYTES ||
          serializedBytes > CACHE_BYTES
        ) {
          throw new Error("Camera GOP exceeds JPEG decoder budget");
        }
        if (key(event) === key(target)) {
          hasTarget = true;
        }
        events.push(event);
        packets.push(video.data);
      }
      signal.throwIfAborted();
      if (!hasTarget || events.length === 0 || key(events[0]!) !== key(first)) {
        throw new Error("Incomplete camera GOP");
      }
      const id = crypto.randomUUID();
      const cancel = () => {
        void this.bridge.cancel(id).catch(() => undefined);
      };
      signal.addEventListener("abort", cancel, { once: true });
      let images: Uint8Array[];
      try {
        signal.throwIfAborted();
        images = await this.bridge.decode(id, targetVideo.codec, packets);
      } finally {
        signal.removeEventListener("abort", cancel);
      }
      signal.throwIfAborted();
      if (
        images.length !== events.length ||
        images.some((jpeg) => !(jpeg instanceof Uint8Array) || jpeg.length === 0) ||
        images.reduce((total, jpeg) => total + jpeg.length, 0) > MAX_JPEG_OUTPUT_BYTES
      ) {
        throw new Error("Invalid JPEG decoder response");
      }
      events.forEach((event, index) => this.#remember(event, images[index]!));
      const jpeg =
        images[
          events.findIndex(
            (event) =>
              key(event) === key(target) &&
              event.message.length === target.message.length &&
              event.message.every((byte, i) => byte === target.message[i]),
          )
        ];
      if (!jpeg) {
        throw new Error("Missing requested JPEG");
      }
      return encodeJpeg(target, camera, targetVideo, jpeg);
    });
  }

  public async *messageIterator(
    args: MessageIteratorArgs,
  ): AsyncIterableIterator<IteratorResult<Uint8Array>> {
    const signal = this.#signal(args.abort);
    const alerted = new Set<string>();
    for await (const item of this.source.messageIterator({
      ...args,
      topics: this.#topics(args.topics),
      abort: signal,
    })) {
      if (signal.aborted) {
        return;
      }
      if (item.type !== "message-event") {
        yield item;
        continue;
      }
      const event = item.msgEvent;
      const camera = this.#byRaw.get(event.topic);
      if (camera && args.topics.has(camera.jpegTopic)) {
        try {
          const jpeg = await this.#jpegFor(event, camera, signal);
          if (signal.aborted) {
            return;
          }
          yield { type: "message-event", msgEvent: jpeg };
        } catch (error) {
          if (signal.aborted) {
            return;
          }
          if (!alerted.has(camera.jpegTopic)) {
            alerted.add(camera.jpegTopic);
            yield {
              type: "alert",
              connectionId: camera.connectionId,
              alert: {
                severity: "warn",
                message: "Native JPEG decode failed: " + camera.rawTopic,
                tip: String(error),
              },
            };
          }
        }
      }
      if (args.topics.has(event.topic)) {
        yield item;
      }
    }
  }

  public async getAdjacentMessageTime(
    topic: string,
    time: Time,
    direction: "previous" | "next",
  ): Promise<Time | undefined> {
    return await this.source.getAdjacentMessageTime?.(
      this.#byJpeg.get(topic)?.rawTopic ?? topic,
      time,
      direction,
    );
  }

  public async getBackfillMessages(args: GetBackfillMessagesArgs): Promise<Event[]> {
    const signal = this.#signal(args.abortSignal);
    const raw = await this.source.getBackfillMessages({
      ...args,
      topics: this.#topics(args.topics),
      abortSignal: signal,
    });
    const output: Event[] = [];
    for (const event of raw) {
      if (signal.aborted) {
        return [];
      }
      const camera = this.#byRaw.get(event.topic);
      if (camera && args.topics.has(camera.jpegTopic)) {
        try {
          output.push(await this.#jpegFor(event, camera, signal));
        } catch (error) {
          if (!signal.aborted) {
            log.warn("Native JPEG backfill failed", error);
          }
        }
      }
      if (args.topics.has(event.topic)) {
        output.push(event);
      }
    }
    return signal.aborted ? [] : output.sort((a, b) => compare(a.receiveTime, b.receiveTime));
  }

  public async terminate(): Promise<void> {
    this.#session.abort();
    this.#cache.clear();
    this.#cacheBytes = 0;
    await this.source.terminate?.();
  }
}
