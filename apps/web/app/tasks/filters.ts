// The board's state lives in the URL (/tasks?status=done&area=web&q=outbox), so a filtered board
// can be shared and Back works. The page already holds the tasks, so filtering happens here, in
// the browser. Pure: used by the page and its tests.

import { TASK_AREAS, TASK_SIZES, type PublicTask, type TaskArea, type TaskSize } from "@nw/contracts";

import { AREA_LABELS } from "../../components/board/labels";

/** What a visitor can do with a task: take it, watch it being built, weigh in on it, or look back. */
export const BOARD_TABS = ["open", "building", "ideas", "done"] as const;
export type BoardTab = (typeof BOARD_TABS)[number];

export type Filters = {
  tab: BoardTab;
  q: string;
  area: TaskArea | "";
  size: TaskSize | "";
  /** "My tasks" (/tasks?mine=1). */
  mine: boolean;
};

export const DEFAULT_FILTERS: Filters = { tab: "open", q: "", area: "", size: "", mine: false };

/** `?status=` values, with the ones older links use (the board had nine status filters). */
const TAB_OF_STATUS: Record<string, BoardTab> = {
  building: "building",
  in_progress: "building",
  in_review: "building",
  ideas: "ideas",
  suggested: "ideas",
  done: "done",
};

/** The first known value: older links could list several ("area=web,api"). */
const firstOf = <T extends string>(value: string | null, options: readonly T[]): T | "" =>
  (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .find((s): s is T => (options as readonly string[]).includes(s)) ?? "";

export function filtersFrom(params: URLSearchParams): Filters {
  return {
    tab: TAB_OF_STATUS[params.get("status") ?? ""] ?? "open",
    // The search covers skills, so an older ?skills= link becomes a search.
    q: (params.get("q") ?? params.get("skills") ?? "").slice(0, 100),
    area: firstOf(params.get("area"), TASK_AREAS),
    size: firstOf(params.get("size"), TASK_SIZES),
    mine: params.has("mine"),
  };
}

/** The page URL's query (without "?"), leaving defaults out. */
export function filtersToSearch(f: Filters): string {
  const p = new URLSearchParams();
  if (f.mine) p.set("mine", "1");
  if (f.tab !== "open") p.set("status", f.tab);
  if (f.q.trim()) p.set("q", f.q.trim());
  if (f.area) p.set("area", f.area);
  if (f.size) p.set("size", f.size);
  return p.toString();
}

/** Search, area and size narrow the list; the tab doesn't count as a filter. */
export const isFiltered = (f: Filters) => !!(f.q.trim() || f.area || f.size);

/** The tab a task is on; null for closed, declined and duplicate ones (their pages still open). */
export function tabOf(task: Pick<PublicTask, "status">): BoardTab | null {
  switch (task.status) {
    case "open":
      return "open";
    case "assigned":
    case "in_review":
      return "building";
    case "suggested":
      return "ideas";
    case "done":
      return "done";
    default:
      return null;
  }
}

/** Every word must appear in the id, title, summary, skills or area. "42" also finds NW-42. */
export function matchesFilters(task: PublicTask, f: Pick<Filters, "q" | "area" | "size">): boolean {
  if (f.area && task.area !== f.area) return false;
  if (f.size && task.size !== f.size) return false;
  const words = f.q.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = [task.id, task.title, task.summary, ...task.skills, task.area ?? "", task.area ? AREA_LABELS[task.area] : ""].join(" ").toLowerCase();
  return words.every((w) => text.includes(w));
}

const sizeRank = (t: PublicTask) => (t.size ? TASK_SIZES.indexOf(t.size) : TASK_SIZES.length);

/**
 * Open: nobody's plan yet first, then the smallest. Ideas: the most +1s first. The others keep
 * the API's order (last change first).
 */
export function sortForTab(tasks: PublicTask[], tab: BoardTab): PublicTask[] {
  if (tab === "open") return [...tasks].sort((a, b) => Number(a.proposalCount > 0) - Number(b.proposalCount > 0) || sizeRank(a) - sizeRank(b));
  if (tab === "ideas") return [...tasks].sort((a, b) => b.voteCount - a.voteCount);
  return tasks;
}

/** S and M: work that fits into evenings, so a good first task. */
export const isSmall = (task: Pick<PublicTask, "size">) => task.size === "S" || task.size === "M";
