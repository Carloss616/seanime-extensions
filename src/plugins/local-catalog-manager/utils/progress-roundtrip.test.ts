import { describe, expect, test } from "bun:test";
import { encodeMediaId } from "../../../_utils/custom-source-id";
import type { GistClient } from "../../../_utils/gist/client.ts";
import { createLogger } from "../../../_utils/logger";
import {
  buildEncodedMediaIdLookup,
  collectionLocalIds,
  entriesWithUnsetFields,
  syncProgressRoundTrip,
} from "./progress-roundtrip.ts";

const FILES = ["progress.json"];

describe("buildEncodedMediaIdLookup", () => {
  test("maps every merged manga key via encodeMediaId", () => {
    const merged: LocalProgress = {
      version: 1,
      updatedAt: 1,
      manga: { "1": { updatedAt: 1 }, "42": { updatedAt: 2 } },
      anime: {},
    };
    const map = buildEncodedMediaIdLookup(merged, 7);
    expect(map.get(1)).toBe(encodeMediaId(7, 1));
    expect(map.get(42)).toBe(encodeMediaId(7, 42));
    expect(map.size).toBe(2);
  });
});

describe("custom-source collection entries", () => {
  const collection = {
    MediaListCollection: {
      lists: [
        {
          entries: [
            {
              id: 1,
              media: { id: encodeMediaId(7, 1) },
              score: 0,
              progress: 3,
            },
            { id: 2, media: { id: encodeMediaId(7, 2) }, progress: 1 },
            { id: 3, media: { id: encodeMediaId(8, 3) } },
            { id: 4, media: { id: 105 } },
          ],
        },
      ],
    },
  } as unknown as $app.AL_MangaCollection;

  test("collectionLocalIds keeps only this extId's local ids", () => {
    expect([...collectionLocalIds(collection, 7)]).toEqual([1, 2]);
  });

  test("entriesWithUnsetFields fills only the nil fields, of any custom-source", () => {
    expect(entriesWithUnsetFields(collection)).toEqual([
      { mediaId: encodeMediaId(7, 2), score: 0, progress: undefined },
      { mediaId: encodeMediaId(8, 3), score: 0, progress: 0 },
    ]);
  });

  test("tolerates a missing collection", () => {
    expect(collectionLocalIds(undefined, 7).size).toBe(0);
    expect(entriesWithUnsetFields(undefined)).toEqual([]);
  });
});

describe("syncProgressRoundTrip", () => {
  test("merges, applies remote-newer, and skips no-op push", async () => {
    const remoteDoc: LocalProgress = {
      version: 1,
      updatedAt: 100,
      manga: { "1": { progress: 5, updatedAt: 100 } },
      anime: {},
    };
    const localDoc: LocalProgress = {
      version: 1,
      updatedAt: 50,
      manga: { "1": { progress: 3, updatedAt: 50 } },
      anime: {},
    };
    let pushed = false;
    const client = {
      async getGistFiles() {
        return { "progress.json": JSON.stringify(remoteDoc) };
      },
      async updateGistFile() {
        pushed = true;
      },
    } as unknown as GistClient;
    const updates: number[] = [];
    const result = await syncProgressRoundTrip({
      client,
      gistId: "abc",
      files: FILES,
      local: localDoc,
      now: 200,
      log: createLogger(),
      mediaIdByLocalId: new Map([[1, 9001]]),
      inCollection: (id) => id === 1,
      updateEntry: (mediaId) => {
        updates.push(mediaId);
      },
    });
    expect(result.applied).toBe(1);
    expect(updates).toEqual([9001]);
    expect(result.merged.manga["1"]?.progress).toBe(5);
    expect(pushed).toBe(false);
  });

  test("skipApply merges and pushes without calling applyRemote", async () => {
    const remoteDoc: LocalProgress = {
      version: 1,
      updatedAt: 100,
      manga: { "1": { progress: 5, updatedAt: 100 } },
      anime: {},
    };
    const localDoc: LocalProgress = {
      version: 1,
      updatedAt: 50,
      manga: {},
      anime: {},
    };
    let updateCalled = false;
    const client = {
      async getGistFiles() {
        return { "progress.json": JSON.stringify(remoteDoc) };
      },
      async updateGistFile() {},
    } as unknown as GistClient;
    const result = await syncProgressRoundTrip({
      client,
      gistId: "abc",
      files: FILES,
      local: localDoc,
      now: 200,
      log: createLogger(),
      skipApply: true,
      updateEntry: () => {
        updateCalled = true;
      },
    });
    expect(result.applied).toBe(0);
    expect(updateCalled).toBe(false);
    expect(result.merged.manga["1"]?.progress).toBe(5);
  });

  test("drops keys missing from the gist's catalog, read and written", async () => {
    const doc = (manga: LocalProgress["manga"]): LocalProgress => ({
      version: 1,
      updatedAt: 1,
      manga,
      anime: {},
    });
    let written = "";
    const client = {
      async getGistFiles() {
        return {
          "progress.json": JSON.stringify(
            doc({
              "1": { progress: 1, updatedAt: 1 },
              "500": { updatedAt: 1 },
              "app:9": { updatedAt: 1 },
            }),
          ),
          "local-catalog.json": JSON.stringify({
            version: 2,
            manga: [{ id: 500, title: { userPreferred: "New" } }],
          }),
        };
      },
      async updateGistFile(_id: string, _name: string, json: string) {
        written = json;
      },
    } as unknown as GistClient;
    const result = await syncProgressRoundTrip({
      client,
      gistId: "abc",
      files: FILES,
      local: doc({
        "2": { progress: 2, updatedAt: 1 },
        "500": { updatedAt: 1 },
      }),
      now: 2,
      log: createLogger(),
      skipApply: true,
    });
    expect(Object.keys(result.merged.manga).sort()).toEqual(["500", "app:9"]);
    expect(Object.keys(JSON.parse(written).manga).sort()).toEqual([
      "500",
      "app:9",
    ]);
  });

  test("an empty catalog file keeps every key", async () => {
    const client = {
      async getGistFiles() {
        return { "progress.json": "" };
      },
      async updateGistFile() {},
    } as unknown as GistClient;
    const result = await syncProgressRoundTrip({
      client,
      gistId: "abc",
      files: FILES,
      local: {
        version: 1,
        updatedAt: 1,
        manga: { "1": { progress: 1, updatedAt: 1 } },
        anime: {},
      },
      now: 2,
      log: createLogger(),
      skipApply: true,
    });
    expect(Object.keys(result.merged.manga)).toEqual(["1"]);
  });

  test("a failed gist read throws before any write", async () => {
    let wrote = false;
    const client = {
      async getGistFiles() {
        throw new Error("offline");
      },
      async updateGistFile() {
        wrote = true;
      },
    } as unknown as GistClient;
    await expect(
      syncProgressRoundTrip({
        client,
        gistId: "abc",
        files: FILES,
        local: {
          version: 1,
          updatedAt: 1,
          manga: { "1": { progress: 1, updatedAt: 1 } },
          anime: {},
        },
        now: 2,
        log: createLogger(),
        skipApply: true,
      }),
    ).rejects.toThrow("offline");
    expect(wrote).toBe(false);
  });
});
