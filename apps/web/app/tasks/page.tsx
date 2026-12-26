import type { Metadata } from "next";
import { Suspense } from "react";

import { getTaskPage } from "@/lib/board";

import { TaskBoard, TaskBoardFallback } from "./task-board";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: "Tasks",
  description: "Open tasks on the software Novawerk runs on: the site, the admin panel, the API and the agents. Pick one, say how you'd do it, open a pull request.",
  path: "/tasks",
});

/**
 * The board. Everything not finished, and what's done, up to 100 each: cached and prerendered.
 * The tab, the search and the filters are in the URL and applied in the browser.
 */
export default async function TasksPage() {
  const [active, done] = await Promise.all([getTaskPage("limit=100"), getTaskPage("status=done&limit=100")]);
  return (
    <Suspense fallback={<TaskBoardFallback active={active} done={done} />}>
      <TaskBoard active={active} done={done} />
    </Suspense>
  );
}
