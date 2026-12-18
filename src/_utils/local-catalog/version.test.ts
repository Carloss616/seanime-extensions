import { describe, expect, test } from "bun:test";
import {
  assertWritable,
  CATALOG_VERSION,
  fileVersion,
  isNewerFormat,
} from "./version";

describe("format version guard", () => {
  test("refuses a file at a higher version", () => {
    let error: unknown;
    try {
      assertWritable(
        JSON.stringify({ version: 3, manga: [] }),
        CATALOG_VERSION,
      );
    } catch (e) {
      error = e;
    }
    expect(isNewerFormat(error)).toBe(true);
  });

  test("writes over one at the version it knows, a lower one or none", () => {
    for (const text of ['{"version":2}', '{"version":1}', "[]", "", "{"])
      expect(() => assertWritable(text, CATALOG_VERSION)).not.toThrow();
    expect(fileVersion('{"version":7}')).toBe(7);
  });
});
