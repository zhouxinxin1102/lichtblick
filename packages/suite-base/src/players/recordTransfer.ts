// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { v4 as uuid } from "uuid";

type Reply = { packet: Uint8Array; token?: string };

// Small batches and old preload versions return inline. For a large batch
// the renderer receives sole ownership of a V8 buffer via a one-shot port.
export async function receiveRecord(
  request: (channel: string, secret: string) => Promise<Reply>,
): Promise<Reply> {
  const channel = uuid();
  const secret = uuid();
  let port: MessagePort | undefined;
  let finish: (bytes: Uint8Array) => void = () => undefined;
  const received = new Promise<Uint8Array>((resolve) => {
    finish = resolve;
  });
  function connect(event: MessageEvent) {
    if (
      event.source !== window ||
      event.data?.recordChannel !== channel ||
      !event.ports[0] ||
      port
    ) {
      return;
    }
    port = event.ports[0];
    port.onmessage = (message) => {
      if (message.data instanceof Uint8Array && message.data.length >= 4) {
        finish(message.data);
      }
    };
    port.postMessage(secret);
  }
  window.addEventListener("message", connect);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const reply = await request(channel, secret);
    if (reply.packet.length !== 0) {
      return reply;
    }
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error("Record transfer expired"));
      }, 5000);
    });
    return { packet: await Promise.race([received, timeout]) };
  } finally {
    clearTimeout(timer);
    window.removeEventListener("message", connect);
    port?.close();
  }
}
