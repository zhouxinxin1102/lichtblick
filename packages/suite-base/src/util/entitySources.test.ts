// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { resolveEntitySource, sourceReference } from "./entitySources";

it("resolves only own data properties, preserving identity, nulls and punctuation", () => {
  const object = { "a.b": [null, { value: 1234567890123456789n }] };
  expect(resolveEntitySource(object, []).value).toBe(object);
  expect(resolveEntitySource(object, ["a.b", 0])).toEqual({ value: null });
  expect(resolveEntitySource(object, ["a.b", 1]).value).toBe(object["a.b"][1]);
  expect(
    resolveEntitySource(JSON.parse('{"__proto__":{"value":2}}'), ["__proto__", "value"]),
  ).toEqual({ value: 2 });
});

it.each([
  ["__proto__"],
  ["constructor"],
  ["items", -1],
  ["items", 0.1],
  ["items", NaN],
  ["items", Number.MAX_SAFE_INTEGER + 1],
  ["items", 1],
  ["items", "0"],
  ["empty", "x"],
  ["missing"],
])("rejects unsafe/missing paths %j", (...path) => {
  expect(resolveEntitySource({ items: [1], empty: null }, path).error).toBeDefined();
});

it("never invokes a getter and isolates copied declaration paths", () => {
  const get = jest.fn();
  expect(
    resolveEntitySource(Object.defineProperty({}, "secret", { get }), ["secret"]).error,
  ).toBeDefined();
  expect(get).not.toHaveBeenCalled();
  const path = ["items", 0];
  const reference = sourceReference({ items: [1] }, path);
  path[1] = 9;
  expect(reference).toEqual({ path: ["items", 0] });
});
