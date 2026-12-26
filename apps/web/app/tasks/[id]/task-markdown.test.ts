import { describe, expect, it } from "vitest";

import { taskMarkdown } from "./task-markdown";

const task = {
  id: "NW-16",
  title: "A partner board",
  summary: "See partners by stage.",
  body: "Add a board view.",
  criteria: ["Moves are recorded", "Light and dark"],
  repo: "Novawerk/novawerk-workspace",
};

describe("a task as Markdown for an agent", () => {
  it("has the link, the why, every done-when line and the PR line", () => {
    const md = taskMarkdown(task, "https://novawerk.io");
    expect(md).toContain("# NW-16: A partner board\n\nhttps://novawerk.io/tasks/NW-16");
    expect(md).toContain("Add a board view.");
    expect(md).toContain("- Moves are recorded\n- Light and dark");
    expect(md).toContain("`Task: NW-16`");
  });

  it("falls back to the summary and leaves out empty parts", () => {
    const md = taskMarkdown({ ...task, body: "", criteria: [], repo: "" }, "https://novawerk.io");
    expect(md).toContain("See partners by stage.");
    expect(md).not.toContain("Done when");
    expect(md).not.toContain("Repo:");
  });
});
