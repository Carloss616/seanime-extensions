import { describe, expect, test } from "bun:test";
import {
  randomLocalId,
  removeEntry,
  upsertEntry,
  validateEntry,
} from "./catalog.ts";

// Shared parse/serialize tests: src/_utils/local-catalog/catalog.test.ts.

describe("randomLocalId", () => {
  const seq =
    (...values: number[]) =>
    () =>
      values.shift() ?? 0;
  test("spans [1, 2^40) and skips taken ids", () => {
    expect(randomLocalId(new Set(), seq(0))).toBe(1);
    expect(randomLocalId(new Set(), seq(0.999999999999999))).toBeLessThan(
      2 ** 40,
    );
    const taken = new Set([1, 1 + Math.floor(0.5 * (2 ** 40 - 1))]);
    expect(randomLocalId(taken, seq(0, 0.5, 0.25))).toBe(
      1 + Math.floor(0.25 * (2 ** 40 - 1)),
    );
  });
  test("draws a valid id with Math.random", () => {
    const id = randomLocalId(new Set());
    expect(Number.isInteger(id)).toBe(true);
    expect(id).toBeGreaterThanOrEqual(1);
    expect(id).toBeLessThan(2 ** 40);
  });
});

describe("upsertEntry", () => {
  test("inserts a new entry", () => {
    const out = upsertEntry([{ id: 1, title: { userPreferred: "a" } }], {
      id: 2,
      title: { userPreferred: "b" },
    });
    expect(out.map((e) => e.id)).toEqual([1, 2]);
  });
  test("replaces an entry with the same id (no duplicate)", () => {
    const out = upsertEntry([{ id: 1, title: { userPreferred: "a" } }], {
      id: 1,
      title: { userPreferred: "a2" },
    });
    expect(out.map((e) => e.id)).toEqual([1]);
    expect(out[0].title?.userPreferred).toBe("a2");
  });
});

describe("removeEntry", () => {
  test("drops the entry with the id", () => {
    const out = removeEntry(
      [
        { id: 1, title: { userPreferred: "a" } },
        { id: 2, title: { userPreferred: "b" } },
      ],
      1,
    );
    expect(out.map((e) => e.id)).toEqual([2]);
  });
});

describe("validateEntry", () => {
  test("requires a positive integer id and a non-empty title", () => {
    expect(validateEntry({ id: 1, title: { userPreferred: "a" } })).toBeNull();
    expect(
      validateEntry({ id: 2 ** 40 - 1, title: { userPreferred: "a" } }),
    ).toBeNull();
    expect(
      validateEntry({ id: 2 ** 40, title: { userPreferred: "a" } }),
    ).toBeTypeOf("string");
    expect(validateEntry({ id: 0, title: { userPreferred: "a" } })).toBeTypeOf(
      "string",
    );
    expect(validateEntry({ id: 1, title: { userPreferred: "  " } })).toBeTypeOf(
      "string",
    );
  });
  test("accepts an object title with a resolvable string", () => {
    expect(validateEntry({ id: 1, title: { english: "E" } })).toBeNull();
    expect(validateEntry({ id: 1, title: {} })).toBeTypeOf("string");
  });
});
