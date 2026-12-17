import type { MetadataRoute } from "next";

import { getContributorPage, getTaskPage } from "@/lib/board";
import { SITE_URL } from "@/lib/site";

/** Static pages, most important first. */
const PAGES: { path: string; changeFrequency: "daily" | "weekly" | "monthly" | "yearly"; priority: number }[] = [
  { path: "/", changeFrequency: "weekly", priority: 1 },
  { path: "/about", changeFrequency: "monthly", priority: 0.8 },
  { path: "/submit", changeFrequency: "monthly", priority: 0.8 },
  { path: "/contribute", changeFrequency: "weekly", priority: 0.8 },
  { path: "/tasks", changeFrequency: "daily", priority: 0.7 },
  { path: "/lengsaeb", changeFrequency: "monthly", priority: 0.7 },
  { path: "/contributors", changeFrequency: "weekly", priority: 0.6 },
  { path: "/contribute/guide", changeFrequency: "monthly", priority: 0.5 },
  { path: "/brand", changeFrequency: "yearly", priority: 0.4 },
  { path: "/privacy", changeFrequency: "yearly", priority: 0.2 },
  { path: "/imprint", changeFrequency: "yearly", priority: 0.2 },
];

/** Enough pages for the whole board today; a cap so a broken cursor can't loop. */
const MAX_PAGES = 20;

const url = (path: string) => `${SITE_URL}${path === "/" ? "" : path}`;

/** Every public task, from the board's own read (no drafts, nothing private). */
async function taskEntries(): Promise<MetadataRoute.Sitemap> {
  const entries: MetadataRoute.Sitemap = [];
  let cursor: string | null = null;
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = await getTaskPage(`status=all${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    if (!page) break;
    for (const task of page.tasks) {
      entries.push({ url: url(`/tasks/${task.id}`), lastModified: task.updatedAt, changeFrequency: "weekly", priority: 0.5 });
    }
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  return entries;
}

/** Public profiles only: the API leaves out private ones. */
async function profileEntries(): Promise<MetadataRoute.Sitemap> {
  const entries: MetadataRoute.Sitemap = [];
  let cursor: string | null = null;
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = await getContributorPage(cursor ? `cursor=${encodeURIComponent(cursor)}` : "");
    if (!page) break;
    for (const person of page.contributors) {
      entries.push({ url: url(`/u/${person.handle}`), lastModified: person.lastContributionAt, changeFrequency: "monthly", priority: 0.3 });
    }
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  return entries;
}

/** When the API can't answer, the sitemap still lists the static pages. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [tasks, profiles] = await Promise.all([taskEntries(), profileEntries()]);
  return [
    ...PAGES.map(({ path, changeFrequency, priority }) => ({ url: url(path), changeFrequency, priority })),
    ...tasks,
    ...profiles,
  ];
}
