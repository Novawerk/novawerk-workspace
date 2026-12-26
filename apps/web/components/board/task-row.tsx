// A task in a list (/tasks, /contribute, My tasks). Server-safe.

import type { PublicTask } from "@nw/contracts";
import Link from "next/link";

import { KindChip, StatusLabel } from "./bits";
import { RowVote } from "./votes";
import { AREA_LABELS, boardState, formatDate, personLabel, plural, SIZE_TIME, werkOf } from "./labels";

/** Enough to say what someone needs to know; the task page lists them all. */
const MAX_SKILLS = 3;

/**
 * What it is and why on the left, what it takes on the right. An open task says how long it takes
 * instead of "Open"; anything else says where it stands. The whole row opens the task.
 */
export function TaskRow({ task }: { task: PublicTask }) {
  const state = boardState(task);
  const meta = [
    task.area ? AREA_LABELS[task.area] : null,
    ...task.skills.slice(0, MAX_SKILLS),
    task.suggestedBy ? `Suggested by ${personLabel(task.suggestedBy)}` : null,
    task.postCount > 0 ? plural(task.postCount, "post") : null,
  ].filter((m) => m !== null);

  return (
    <li className="relative grid gap-x-8 gap-y-3 border-t border-line px-4 py-5 first:border-t-0 hover:bg-subtle sm:grid-cols-[minmax(0,1fr)_200px] sm:px-6">
      <div className="grid min-w-0 content-start gap-1.5">
        <Link
          href={`/tasks/${task.id}`}
          className="text-[17px] leading-snug font-medium tracking-tight after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-offset-[-2px] focus-visible:after:outline-accent"
        >
          {task.title}
        </Link>
        {task.summary ? <p className="max-w-[64ch] text-[15px] text-muted">{task.summary}</p> : null}
        <p className="flex flex-wrap gap-x-2 gap-y-1 text-[13px] text-muted">
          <span className="font-mono">{task.id}</span>
          {meta.map((m) => (
            <span key={m} className="inline-flex gap-x-2">
              <span aria-hidden="true">·</span>
              {m}
            </span>
          ))}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm sm:grid sm:content-start">
        {state === "open" || state === "proposed" ? (
          <>
            {task.size ? (
              <>
                <span className="font-medium">{SIZE_TIME[task.size]}</span>
                <span className="text-muted">
                  Size {task.size}, {werkOf(task.size)} Werk
                </span>
              </>
            ) : null}
            {state === "proposed" ? <StatusLabel task={task} /> : null}
          </>
        ) : (
          <>
            <StatusLabel task={task} />
            {state === "suggested" ? (
              <span className="inline-flex items-center gap-1.5">
                <RowVote task={task} />
                <KindChip kind={task.kind} />
              </span>
            ) : state === "done" ? (
              <span className="text-muted">
                {task.assignee ? `${personLabel(task.assignee)}, ` : null}
                {formatDate(task.updatedAt)}
              </span>
            ) : null}
          </>
        )}
      </div>
    </li>
  );
}

export function TaskList({ tasks }: { tasks: PublicTask[] }) {
  return (
    <ul className="border border-line bg-paper">
      {tasks.map((task) => (
        <TaskRow key={task.id} task={task} />
      ))}
    </ul>
  );
}
