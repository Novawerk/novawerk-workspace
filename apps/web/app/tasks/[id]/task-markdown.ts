import type { PublicTaskDetail } from "@nw/contracts";

/** The task as Markdown, to paste into a coding agent. Only what the page shows. */
export function taskMarkdown(
  task: Pick<PublicTaskDetail, "id" | "title" | "summary" | "body" | "criteria" | "repo">,
  origin: string,
): string {
  return [
    `# ${task.id}: ${task.title}`,
    `${origin}/tasks/${task.id}`,
    task.repo ? `Repo: https://github.com/${task.repo}` : null,
    `## What and why\n\n${task.body || task.summary}`,
    task.criteria.length ? `## Done when\n\n${task.criteria.map((c) => `- ${c}`).join("\n")}` : null,
    `## Before you start\n\nRead AGENTS.md and CONTRIBUTING.md in the repo. Draft a plan first: what you'll change and how you'll test it. The pull request needs the line \`Task: ${task.id}\` in its description.`,
  ]
    .filter((part) => part !== null)
    .join("\n\n")
    .concat("\n");
}
