// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

const TOPIC_PREFIX_REGEX = /^.+\/(?=.)/;

/**
 * Get a prefix of the given `topic` which can be used to match against related image, calibration, or annotation topics.
 *
 * Matches everything up to the last `/` in a topic name, e.g. `getTopicMatchPrefix("/a/b/c")` returns `"/a/b/"`.
 */
export function getTopicMatchPrefix(topic: string): string | undefined {
  return TOPIC_PREFIX_REGEX.exec(topic)?.[0];
}

/**
 * Sort the given `array` so items for which `key(item)` matches the prefix of the given `imageTopic` are at the beginning.
 */
export function sortPrefixMatchesToFront<T>(
  array: T[],
  imageTopic: string,
  key: (item: T) => string,
): void {
  const prefix = getTopicMatchPrefix(imageTopic);
  if (prefix == undefined) {
    return;
  }
  array.sort((a, b) => {
    const matchesA = key(a).startsWith(prefix);
    const matchesB = key(b).startsWith(prefix);
    return matchesA === matchesB ? 0 : matchesA ? -1 : 1;
  });
}

/**
 * Match the camera namespace rather than the first topic with a shared prefix.
 * Accept ROS image transports and flat camera-specific names, but never guess
 * between multiple equally plausible calibrations.
 */
export function matchingCalibrationTopics(imageTopic: string, topics: Iterable<string>): string[] {
  const transportlessTopic = imageTopic.replace(/\/jpeg$/i, "").replace(
    /\/(?:compressed(?:Depth)?|theora|h26[45]|ffmpeg)$/i,
    "",
  );
  const imageBase = transportlessTopic.replace(
    /(?:^|\/|_)(?:image(?:_raw|_rect(?:_color)?|_color|_mono)?|video)$/i,
    "",
  );
  const imageNamespace = getTopicMatchPrefix(transportlessTopic);
  let bestScore = 0;
  let matches: string[] = [];
  for (const topic of new Set(topics)) {
    const calibrationBase = topic.replace(
      /(?:^|\/|_)(?:camera_info|camera_calibration|calibration)$/i,
      "",
    );
    const score =
      imageBase && calibrationBase !== topic && calibrationBase === imageBase
        ? 2
        : imageNamespace != undefined &&
            (imageBase === transportlessTopic || imageBase + "/" === imageNamespace) &&
            getTopicMatchPrefix(topic) === imageNamespace
          ? 1
          : 0;
    if (score > bestScore) {
      bestScore = score;
      matches = [topic];
    } else if (score > 0 && score === bestScore) {
      matches.push(topic);
    }
  }
  return matches;
}

export function matchCalibrationTopic(
  imageTopic: string,
  topics: Iterable<string>,
): string | undefined {
  const matches = matchingCalibrationTopics(imageTopic, topics);
  return matches.length === 1 ? matches[0] : undefined;
}
