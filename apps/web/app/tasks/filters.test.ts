import type { PublicTask } from "@nw/contracts";
import { describe, expect, it } from "vitest";

import { DEFAULT_FILTERS, filtersFrom, filtersToSearch, isFiltered, matchesFilters, sortForTab, tabOf } from "./filters";

const from = (q: string) => filtersFrom(new URLSearchParams(q));

const task = (over: Partial<PublicTask>): PublicTask => ({
  id: "NW-1",
  number: 1,
  kind: "task",
  title: "Paginate the admin lists",
  summary: "Long lists load slowly.",
  area: "admin",
  size: "M",
  werk: 3,
  skills: ["TypeScript"],
  status: "open",
  proposalCount: 0,
  postCount: 0,
  voteCount: 0,
  assignee: null,
  suggestedBy: null,
  where: null,
  needsInfo: false,
  prUrl: null,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
  ...over,
});

describe("board filters in the URL", () => {
  it("reads defaults from an empty query", () => {
    expect(from("")).toEqual(DEFAULT_FILTERS);
    expect(filtersToSearch(DEFAULT_FILTERS)).toBe("");
  });

  it("round-trips through the page URL", () => {
    const f = from("mine=1&q=outbox&area=admin&size=M&status=done");
    expect(from(filtersToSearch(f))).toEqual(f);
  });

  it("drops unknown values", () => {
    expect(from("area=nope&size=XXL&status=bogus")).toEqual(DEFAULT_FILTERS);
  });

  it("keeps links to the older board working", () => {
    expect(from("status=in_progress").tab).toBe("building");
    expect(from("status=in_review").tab).toBe("building");
    expect(from("status=suggested&sort=votes&view=board").tab).toBe("ideas");
    expect(from("status=proposals").tab).toBe("open");
    expect(from("status=open").tab).toBe("open");
    expect(from("area=nope,web,api").area).toBe("web");
    expect(from("skills=react").q).toBe("react");
  });

  it("knows when the list is narrowed", () => {
    expect(isFiltered(from("status=done"))).toBe(false);
    expect(isFiltered(from("q=%20"))).toBe(false);
    expect(isFiltered(from("size=S"))).toBe(true);
  });
});

describe("sorting tasks into the board", () => {
  it("puts each status on one tab and leaves closed ones off", () => {
    expect((["open", "assigned", "in_review", "suggested", "done", "closed", "declined", "duplicate"] as const).map((status) => tabOf({ status }))).toEqual([
      "open", "building", "building", "ideas", "done", null, null, null,
    ]);
  });

  it("searches id, title, summary, skills and area, every word", () => {
    const t = task({ id: "NW-42" });
    for (const q of ["42", "nw-42", "ADMIN lists", "slowly", "typescript", "panel"]) expect(matchesFilters(t, { q, area: "", size: "" })).toBe(true);
    expect(matchesFilters(t, { q: "admin outbox", area: "", size: "" })).toBe(false);
    expect(matchesFilters(t, { q: "", area: "web", size: "" })).toBe(false);
    expect(matchesFilters(t, { q: "", area: "admin", size: "S" })).toBe(false);
  });

  it("shows open tasks nobody planned yet first, smallest first, and ideas by votes", () => {
    const ids = (list: PublicTask[]) => list.map((t) => t.id);
    const open = [task({ id: "NW-1", size: "L" }), task({ id: "NW-2", size: "S", proposalCount: 1 }), task({ id: "NW-3", size: "S" })];
    expect(ids(sortForTab(open, "open"))).toEqual(["NW-3", "NW-1", "NW-2"]);
    const ideas = [task({ id: "NW-4", voteCount: 1 }), task({ id: "NW-5", voteCount: 4 })];
    expect(ids(sortForTab(ideas, "ideas"))).toEqual(["NW-5", "NW-4"]);
  });
});
