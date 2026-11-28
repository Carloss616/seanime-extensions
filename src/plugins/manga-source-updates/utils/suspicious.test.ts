import { describe, expect, test } from "bun:test";
import { countedSources, suspiciousSources } from "./suspicious";
import type { ProviderProbe } from "./types";

describe("suspiciousSources", () => {
  test("a source far above the median of the others", () => {
    expect([
      ...suspiciousSources(Object.entries({ a: 100, b: 101, c: 160 }), 10),
    ]).toEqual(["c"]);
    expect([
      ...suspiciousSources(
        Object.entries({ a: 100, b: 102, c: 104, d: 300 }),
        10,
      ),
    ]).toEqual(["d"]);
  });

  test("exactly the threshold above is not suspicious", () => {
    expect(
      suspiciousSources(Object.entries({ a: 100, b: 100, c: 120 }), 10).size,
    ).toBe(0);
  });

  test("needs at least two other sources", () => {
    expect(suspiciousSources(Object.entries({ a: 100, b: 500 }), 10).size).toBe(
      0,
    );
  });

  test("never flags half or more of the sources", () => {
    expect(
      suspiciousSources(Object.entries({ a: 10, b: 100, c: 100 }), 10).size,
    ).toBe(0);
  });
});

describe("countedSources", () => {
  const p = (
    provider: string,
    latest: number,
    o: Partial<ProviderProbe> = {},
  ) => ({
    provider,
    providerName: provider,
    latest,
    count: 5,
    matched: true,
    errored: false,
    updatedAt: 1,
    ...o,
  });

  test("matched, installed, not excluded, and not suspicious", () => {
    const probes = {
      a: p("a", 100),
      b: p("b", 101),
      c: p("c", 102),
      d: p("d", 300),
      gone: p("gone", 100),
      off: p("off", 100),
      nm: p("nm", 0, { matched: false, count: 0 }),
      "local-manga": p("local-manga", 100),
    };
    const installed = {
      a: "A",
      b: "B",
      c: "C",
      d: "D",
      off: "Off",
      nm: "NM",
      "local-manga": "Local",
    };
    const { counted, odd } = countedSources(
      probes,
      installed,
      { off: "other" },
      10,
    );
    expect(counted.map((x) => x.provider)).toEqual(["a", "b", "c"]);
    expect([...odd]).toEqual(["d"]);
  });
});
