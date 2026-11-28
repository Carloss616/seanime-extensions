import { describe, expect, test } from "bun:test";
import { readingEntries, stalestFirst } from "./collection";

describe("readingEntries", () => {
  test("keeps CURRENT entries with media only", () => {
    const col = {
      lists: [
        {
          status: "CURRENT",
          entries: [
            { mediaId: 1, media: { id: 1 } },
            { mediaId: 2, media: null },
          ],
        },
        {
          status: "PLANNING",
          entries: [{ mediaId: 3, media: { id: 3 } }],
        },
      ],
    } as $app.Manga_Collection;

    const ids = readingEntries(col).map((e) => Number(e.mediaId));
    expect(ids).toEqual([1]);
  });
});

describe("stalestFirst", () => {
  test("never scanned first, then oldest, stable and without mutating", () => {
    const es = [
      { id: 1, t: 50 },
      { id: 2, t: 0 },
      { id: 3, t: 10 },
      { id: 4, t: 0 },
    ];
    expect(stalestFirst(es, (e) => e.t).map((e) => e.id)).toEqual([2, 4, 3, 1]);
    expect(es[0].id).toBe(1);
  });
});
