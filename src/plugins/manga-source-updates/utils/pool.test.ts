import { describe, expect, test } from "bun:test";
import { runPool } from "./pool";

describe("runPool", () => {
  test("never runs more than size at once and runs each item once", async () => {
    let active = 0;
    let max = 0;
    const seen: number[] = [];
    await runPool(
      [1, 2, 3, 4, 5, 6, 7],
      3,
      async (n) => {
        active++;
        max = Math.max(max, active);
        await Promise.resolve();
        await Promise.resolve();
        seen.push(n);
        active--;
      },
      () => false,
    );
    expect(max).toBe(3);
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  test("stop prevents new items", async () => {
    const seen: number[] = [];
    await runPool(
      [1, 2, 3, 4],
      1,
      async (n) => {
        seen.push(n);
      },
      () => seen.length >= 2,
    );
    expect(seen).toEqual([1, 2]);
  });

  test("size below 1 runs one worker", async () => {
    const seen: number[] = [];
    await runPool(
      [1, 2],
      0,
      async (n) => {
        seen.push(n);
      },
      () => false,
    );
    expect(seen).toEqual([1, 2]);
  });
});
