import { describe, expect, test } from "bun:test";
import {
  clearedExclusions,
  expiredAutoExclusions,
  judgeProbe,
} from "./exclusions";
import type { ProviderProbe } from "./types";

const probe = (o: Partial<ProviderProbe> = {}): ProviderProbe => ({
  provider: "a",
  providerName: "A",
  latest: 20,
  count: 20,
  matched: true,
  errored: false,
  updatedAt: 1,
  ...o,
});
const noMatch = { count: 0, matched: false };

describe("clearedExclusions", () => {
  const excluded = {
    "1": { asura: { reason: "not-matched" as const, updatedAt: 10 } },
    "2": { mangadex: { reason: "error-found" as const, updatedAt: 10 } },
  };
  const pinned = {
    "1": { asura: { updatedAt: 10 } },
    "2": { mangadex: { updatedAt: 10 } },
  };
  const now = 999;

  test("no mediaId → tombstones every live record", () => {
    const next = clearedExclusions(excluded, pinned, undefined, now);
    expect(next.excluded["1"].asura).toEqual({
      reason: "not-matched",
      updatedAt: now,
      deletedAt: now,
    });
    expect(next.excluded["2"].mangadex).toEqual({
      reason: "error-found",
      updatedAt: now,
      deletedAt: now,
    });
    expect(next.pinned["1"].asura).toEqual({ updatedAt: now, deletedAt: now });
    expect(next.pinned["2"].mangadex).toEqual({
      updatedAt: now,
      deletedAt: now,
    });
  });

  test("mediaId → tombstones only that manga, leaves the rest untouched", () => {
    const next = clearedExclusions(excluded, pinned, 1, now);
    expect(next.excluded["1"].asura).toEqual({
      reason: "not-matched",
      updatedAt: now,
      deletedAt: now,
    });
    expect(next.excluded["2"]).toEqual(excluded["2"]);
    expect(next.pinned["1"].asura).toEqual({ updatedAt: now, deletedAt: now });
    expect(next.pinned["2"]).toEqual(pinned["2"]);
  });

  test("does not mutate the inputs", () => {
    clearedExclusions(excluded, pinned, 1, now);
    expect(excluded["1"].asura).toEqual({
      reason: "not-matched",
      updatedAt: 10,
    });
    expect(pinned["1"].asura).toEqual({ updatedAt: 10 });
  });

  test("clearing an absent mediaId is a no-op copy", () => {
    const next = clearedExclusions(excluded, pinned, 999, now);
    expect(next.excluded).toEqual(excluded);
    expect(next.pinned).toEqual(pinned);
  });

  test("an already-tombstoned record is left as-is (its deletedAt doesn't move)", () => {
    const alreadyGone = {
      "1": {
        asura: { reason: "other" as const, updatedAt: 5, deletedAt: 7 },
      },
    };
    const next = clearedExclusions(alreadyGone, {}, 1, now);
    expect(next.excluded["1"].asura).toEqual({
      reason: "other",
      updatedAt: 5,
      deletedAt: 7,
    });
  });
});

describe("judgeProbe", () => {
  test("a pinned source is never auto-excluded", () => {
    expect(
      judgeProbe(
        {},
        { a: { updatedAt: 1 } },
        probe(noMatch),
        undefined,
        10,
        10,
        5,
      ),
    ).toBeUndefined();
  });

  test("a tombstoned pin doesn't protect", () => {
    expect(
      judgeProbe(
        {},
        { a: { updatedAt: 1, deletedAt: 2 } },
        probe(noMatch),
        undefined,
        10,
        10,
        5,
      ),
    ).toEqual({ reason: "not-matched", updatedAt: 5 });
  });

  test("far behind progress is outdated", () => {
    expect(
      judgeProbe({}, {}, probe({ latest: 30 }), undefined, 50, 10, 5),
    ).toEqual({
      reason: "outdated",
      updatedAt: 5,
    });
  });

  test("a source with new chapters is left alone", () => {
    expect(
      judgeProbe({}, {}, probe({ latest: 30 }), undefined, 10, 10, 5),
    ).toBeUndefined();
  });

  const err = probe({ errored: true, matched: false, count: 0, latest: 0 });

  test("a first fetch error is not excluded", () => {
    expect(judgeProbe({}, {}, err, undefined, 10, 10, 5)).toBeUndefined();
    expect(judgeProbe({}, {}, err, probe(), 10, 10, 5)).toBeUndefined();
  });

  test("a second fetch error in a row is excluded", () => {
    expect(judgeProbe({}, {}, err, err, 10, 10, 5)).toEqual({
      reason: "error-found",
      updatedAt: 5,
    });
  });

  const stale = { reason: "outdated" as const, updatedAt: 0 };
  const week = 7 * 86_400_000;

  test("a recheck drops an auto-exclusion whose source recovered", () => {
    expect(
      judgeProbe({ a: stale }, {}, probe(), undefined, 10, 10, week),
    ).toEqual({ reason: "outdated", updatedAt: week, deletedAt: week });
  });

  test("a recheck re-dates an auto-exclusion still bad", () => {
    expect(
      judgeProbe({ a: stale }, {}, probe(noMatch), undefined, 10, 10, week),
    ).toEqual({ reason: "not-matched", updatedAt: week });
  });

  test("a live exclusion too young to recheck is left alone", () => {
    expect(
      judgeProbe({ a: stale }, {}, probe(), undefined, 10, 10, week - 1),
    ).toBeUndefined();
  });

  test("a manual exclusion is never rechecked", () => {
    const pinned = { a: { updatedAt: 1 } };
    expect(
      judgeProbe({ a: stale }, pinned, probe(), undefined, 10, 10, 9),
    ).toBeUndefined();
  });
});

describe("expiredAutoExclusions", () => {
  const D = 86_400_000;
  const ex = {
    a: { reason: "outdated" as const, updatedAt: 0 },
    b: { reason: "outdated" as const, updatedAt: 0, deletedAt: 1 },
    c: { reason: "other" as const, updatedAt: 0 },
    d: { reason: "not-matched" as const, updatedAt: 2 * D },
  };

  test("only live, unpinned exclusions at least the recheck age old", () => {
    expect(expiredAutoExclusions(ex, { c: { updatedAt: 0 } }, 7 * D)).toEqual([
      "a",
    ]);
  });
});
