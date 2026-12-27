// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { MessageEvent } from "@lichtblick/suite";
import { RosObject, RosValue } from "@lichtblick/suite-base/players/types";
import { EntitySourceInspection } from "@lichtblick/suite-base/util/entitySources";

import { getAnnotationAtPath } from "./normalizeAnnotations";
import { Annotation } from "./types";
import { BaseUserData, Renderable } from "../../../Renderable";

export class RenderableImageAnnotation extends Renderable<BaseUserData, undefined> {
  #details?: { annotation: Annotation; message?: RosObject; event?: MessageEvent };
  #inspection?: EntitySourceInspection;

  public constructor(topicName: string) {
    super(topicName, undefined, {
      receiveTime: 0n,
      messageTime: 0n,
      frameId: "",
      pose: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 0 } },
      settingsPath: [],
      settings: { visible: true },
      topic: topicName,
    });
  }

  protected setAnnotationDetails(
    annotation: Annotation,
    message?: RosObject,
    event?: MessageEvent,
  ): void {
    if (
      this.#details?.annotation === annotation &&
      this.#details.message === message &&
      this.#details.event === event
    ) {
      return;
    }
    this.#details = { annotation, message, event };
    this.name = [this.topic, ...annotation.messagePath].join(" / ");
    const key = JSON.stringify(annotation.messagePath)!;
    this.#inspection =
      event?.originalMessageEvent != undefined && event.annotationSources?.[key] != undefined
        ? {
            entityId: key,
            annotationPath: annotation.messagePath,
            frame: {
              entitySources: event.annotationSources,
              originalMessageEvent: event.originalMessageEvent,
            },
          }
        : undefined;
  }

  public getAnnotationIdentity(): unknown {
    return this.#details;
  }

  public override sourceInspection(): EntitySourceInspection | undefined {
    return this.#inspection;
  }

  public override details(): Record<string, RosValue> {
    const details = this.#details;
    if (details?.message == undefined) {
      return {};
    }
    return {
      annotation: getAnnotationAtPath(details.message, details.annotation.messagePath),
      originalMessage: details.message,
    };
  }
}
