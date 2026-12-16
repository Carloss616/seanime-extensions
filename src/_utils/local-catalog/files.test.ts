import { describe, expect, test } from "bun:test";
import {
  CATALOG_FILES,
  PROGRESS_FILES,
  pickFile,
  swapFileName,
} from "./files.ts";

describe("pickFile", () => {
  test("prefers the new name, falls back to the old one", () => {
    expect(
      pickFile(
        { "local-catalog.json": "new", "seanime-local-catalog.json": "old" },
        CATALOG_FILES,
      ),
    ).toEqual({ name: "local-catalog.json", content: "new" });
    expect(
      pickFile(
        {
          "local-catalog-progress.json": "",
          "seanime-local-progress.json": "old",
        },
        PROGRESS_FILES,
      ),
    ).toEqual({ name: "seanime-local-progress.json", content: "old" });
  });
  test("a gist with neither file gets the new name", () => {
    expect(pickFile({}, CATALOG_FILES)).toEqual({
      name: "local-catalog.json",
      content: "",
    });
  });
});

describe("swapFileName", () => {
  const raw = "https://gist.githubusercontent.com/me/abc/raw";
  test("both ways, for both files", () => {
    expect(swapFileName(`${raw}/seanime-local-catalog.json`)).toBe(
      `${raw}/local-catalog.json`,
    );
    expect(swapFileName(`${raw}/local-catalog.json`)).toBe(
      `${raw}/seanime-local-catalog.json`,
    );
    expect(swapFileName(`${raw}/local-catalog-progress.json`)).toBe(
      `${raw}/seanime-local-progress.json`,
    );
  });
  test("keeps a revision-pinned path", () => {
    expect(swapFileName(`${raw}/0123abcd/seanime-local-catalog.json`)).toBe(
      `${raw}/0123abcd/local-catalog.json`,
    );
  });
  test("other URLs have no counterpart", () => {
    expect(swapFileName("http://localhost:8000/catalog.json")).toBeUndefined();
  });
});
