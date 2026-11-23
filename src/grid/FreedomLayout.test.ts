/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import {
  activeWindowMs,
  arrangeIds,
  dropId,
  moveId,
  nextTileSize,
  sortAuto,
} from "./FreedomLayout";

describe("arrangeIds", () => {
  it("keeps the user's order, drops leavers and appends joiners", () => {
    expect(arrangeIds(["c", "a", "b"], ["a", "b", "c"])).toEqual([
      "c",
      "a",
      "b",
    ]);
    expect(arrangeIds(["c", "a", "b"], ["a", "c", "d"])).toEqual([
      "c",
      "a",
      "d",
    ]);
    expect(arrangeIds([], ["a", "b"])).toEqual(["a", "b"]);
  });
});

describe("moveId", () => {
  it("moves a tile to where another one is", () => {
    expect(moveId(["a", "b", "c", "d"], "a", "c")).toEqual([
      "b",
      "c",
      "a",
      "d",
    ]);
    expect(moveId(["a", "b", "c", "d"], "d", "a")).toEqual([
      "d",
      "a",
      "b",
      "c",
    ]);
  });
});

describe("nextTileSize", () => {
  it("grows a tile one step per click and wraps from full back to icon", () => {
    expect(nextTileSize("icon")).toBe("normal");
    expect(nextTileSize("normal")).toBe("double");
    expect(nextTileSize("double")).toBe("triple");
    expect(nextTileSize("triple")).toBe("full");
    expect(nextTileSize("full")).toBe("icon");
  });
});

describe("dropId", () => {
  it("adds a tile to the arranged area before another, or at the end", () => {
    expect(dropId(["a", "b"], "x", { area: "arranged", before: "b" })).toEqual([
      "a",
      "x",
      "b",
    ]);
    expect(dropId(["a", "b"], "x", { area: "arranged" })).toEqual([
      "a",
      "b",
      "x",
    ]);
  });

  it("moves an arranged tile within the arranged area", () => {
    expect(
      dropId(["a", "b", "c"], "a", { area: "arranged", before: "c" }),
    ).toEqual(["b", "c", "a"]);
    expect(dropId(["a", "b", "c"], "a", { area: "arranged" })).toEqual([
      "b",
      "c",
      "a",
    ]);
  });

  it("sends a tile back to the auto area", () => {
    expect(dropId(["a", "b"], "a", { area: "auto" })).toEqual(["b"]);
  });
});

describe("sortAuto", () => {
  const arrival = new Map([
    ["a", 0],
    ["b", 1],
    ["c", 2],
  ]);

  it("sorts by arrival when nobody has been active", () => {
    expect(sortAuto(["c", "a", "b"], arrival, new Map(), 0)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("puts recently active people first, in order of arrival", () => {
    const lastActive = new Map([
      ["c", 1000],
      ["b", 2000],
    ]);
    expect(sortAuto(["a", "b", "c"], arrival, lastActive, 5000)).toEqual([
      "b",
      "c",
      "a",
    ]);
  });

  it("forgets activity once it is older than the active window", () => {
    const lastActive = new Map([["c", 0]]);
    expect(
      sortAuto(["a", "b", "c"], arrival, lastActive, activeWindowMs + 1),
    ).toEqual(["a", "b", "c"]);
  });
});
