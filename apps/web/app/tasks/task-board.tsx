"use client";

import {
  TASK_AREAS,
  TASK_SIZES,
  type MyProposal,
  type MyTasks as MyTasksData,
  type PublicTask,
  type PublicTaskPage,
} from "@nw/contracts";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { EmptyState, Note, StatusDot } from "@/components/board/bits";
import { AREA_LABELS, ETA_LABELS, formatDate, SIZE_TIME } from "@/components/board/labels";
import { SignInPanel } from "@/components/board/sign-in";
import { TaskList } from "@/components/board/task-row";
import { buttonAccent, buttonOutline, container, eyebrow, field, textLink } from "@/components/ui";
import { track } from "@/lib/analytics";
import { api } from "@/lib/contrib-api";
import { useSession } from "@/lib/session";

import {
  BOARD_TABS,
  DEFAULT_FILTERS,
  filtersFrom,
  filtersToSearch,
  isFiltered,
  isSmall,
  matchesFilters,
  sortForTab,
  tabOf,
  type BoardTab,
  type Filters,
} from "./filters";

const TAB_LABELS: Record<BoardTab, string> = { open: "Open", building: "In progress", ideas: "Ideas", done: "Done" };

const EMPTY: Record<BoardTab, { title: string; text: string }> = {
  open: { title: "Every task is taken right now", text: "New ones land every week. Missing something? Suggest it." },
  building: { title: "Nobody is building right now", text: "Take an open task and you're the first." },
  ideas: { title: "No ideas waiting", text: "Something on the site or in our tools bothers you? Suggest a change, no code needed." },
  done: { title: "Nothing finished yet", text: "Merged tasks land here, with the name of whoever built them." },
};

type FilterName = "search" | "area" | "size" | "status";
type SetFilters = (f: Filters, changed: FilterName | null) => void;

type Props = {
  /** Everything not finished, and what's done: prerendered and cached. null: the API can't answer. */
  active: PublicTaskPage | null;
  done: PublicTaskPage | null;
};

/** The board with the URL's filters. Needs useSearchParams, so the page wraps it in Suspense. */
export function TaskBoard(props: Props) {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const filters = useMemo(() => filtersFrom(new URLSearchParams(params.toString())), [params]);

  const setFilters: SetFilters = (next, changed) => {
    if (changed) track("task_filter", { filter: changed });
    const search = filtersToSearch(next);
    router.replace(search ? `${pathname}?${search}` : pathname, { scroll: false });
  };

  if (filters.mine) return <MyTasks />;
  return <BoardShell {...props} filters={filters} setFilters={setFilters} />;
}

/** What renders before the URL is read (the prerendered page): the open tasks, no controls yet. */
export function TaskBoardFallback(props: Props) {
  return <BoardShell {...props} filters={DEFAULT_FILTERS} setFilters={null} />;
}

/** A cached first page and whatever "Load more" added to it. */
function usePages(first: PublicTaskPage | null, query: string) {
  const [more, setMore] = useState<PublicTaskPage | null>(null);
  const [loading, setLoading] = useState(false);
  const cursor = more ? more.nextCursor : (first?.nextCursor ?? null);
  const loadMore = async () => {
    setLoading(true);
    const res = await api<PublicTaskPage>(`/public/tasks?${query}&cursor=${cursor}`);
    setLoading(false);
    if (res.ok) setMore({ tasks: [...(more?.tasks ?? []), ...res.data.tasks], nextCursor: res.data.nextCursor });
  };
  const tasks = useMemo(() => {
    const all = [...(first?.tasks ?? []), ...(more?.tasks ?? [])];
    return [...new Map(all.map((t) => [t.id, t])).values()];
  }, [first, more]);
  return { tasks, offline: first === null, hasMore: cursor !== null, loading, loadMore };
}

function BoardShell({ active, done, filters, setFilters }: Props & { filters: Filters; setFilters: SetFilters | null }) {
  const activePages = usePages(active, "limit=100");
  const donePages = usePages(done, "status=done&limit=100");
  const pagesOf = (tab: BoardTab) => (tab === "done" ? donePages : activePages);

  const [query, setQuery] = useState(filters.q);
  const [syncedQ, setSyncedQ] = useState(filters.q);
  /** The last search the box itself put in the URL. */
  const [sentQ, setSentQ] = useState(filters.q);
  // The URL changed from outside the box (Back, cleared filters): show its search. When the
  // change is the box's own debounced update, keep what was typed since.
  if (syncedQ !== filters.q) {
    setSyncedQ(filters.q);
    if (filters.q !== sentQ) setQuery(filters.q);
  }

  // The list follows the box at once; the URL follows after a short pause.
  useEffect(() => {
    if (!setFilters || query === filters.q) return;
    const t = setTimeout(() => {
      setSentQ(query);
      setFilters({ ...filters, q: query }, "search");
    }, 350);
    return () => clearTimeout(t);
  }, [query, filters, setFilters]);

  const shown = { ...filters, q: query };
  const update = (next: Partial<Filters>, changed: FilterName | null) => {
    if ("q" in next) setQuery(next.q ?? "");
    setSentQ(next.q ?? query);
    setFilters?.({ ...shown, ...next }, changed);
  };
  const clear = () => update({ q: "", area: "", size: "" }, null);

  // An idea has no part and no size until a maintainer accepts it, so only the search narrows ideas.
  const filtersFor = (tab: BoardTab) => (tab === "ideas" ? { ...shown, area: "" as const, size: "" as const } : shown);
  const inTab = (tab: BoardTab) => pagesOf(tab).tasks.filter((t) => tabOf(t) === tab && matchesFilters(t, filtersFor(tab)));
  const pages = pagesOf(filters.tab);
  const tasks = sortForTab(inTab(filters.tab), filters.tab);
  const narrowed = isFiltered(filtersFor(filters.tab));
  const disabled = !setFilters;

  return (
    <div className={`${container} pb-16`}>
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-5 pt-10 pb-7">
        <div className="grid gap-2">
          <h1 className="text-4xl font-semibold tracking-tight">Tasks</h1>
          <p className="max-w-[52ch] text-[17px] text-muted">
            Real work on the software Novawerk runs on. Pick a task, say how you&apos;d do it, open a pull request.{" "}
            <Link href="/contribute" className={textLink}>
              How it works
            </Link>
          </p>
        </div>
        <Link href="/tasks/suggest" className={buttonOutline}>
          Suggest a task
        </Link>
      </div>

      <div role="group" aria-label="Which tasks" className="flex gap-5 overflow-x-auto border-b border-line-strong [scrollbar-width:none] sm:gap-7">
        {BOARD_TABS.map((tab) => {
          const p = pagesOf(tab);
          return (
            <button
              key={tab}
              type="button"
              disabled={disabled}
              aria-pressed={filters.tab === tab}
              onClick={() => update({ tab }, "status")}
              className="h-11 shrink-0 border-b-2 border-transparent text-[15px] whitespace-nowrap text-muted hover:text-ink aria-pressed:border-accent aria-pressed:font-medium aria-pressed:text-ink"
            >
              {TAB_LABELS[tab]}
              {p.offline ? null : (
                <span className="ml-1.5 font-normal text-muted tabular-nums">
                  {inTab(tab).length}
                  {p.hasMore ? "+" : ""}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div role="search" className="grid grid-cols-2 gap-2 py-4 sm:grid-cols-[minmax(0,1fr)_180px_250px]">
        <input
          type="search"
          aria-label="Search tasks"
          value={query}
          disabled={disabled}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by word, skill or NW-id"
          className={`${field} h-11 max-sm:col-span-2`}
        />
        {filters.tab === "ideas" ? null : (
          <>
            <select aria-label="Part of Novawerk" value={filters.area} disabled={disabled} onChange={(e) => update({ area: e.target.value as Filters["area"] }, "area")} className={`${field} h-11`}>
              <option value="">Any part</option>
              {TASK_AREAS.map((a) => (
                <option key={a} value={a}>
                  {AREA_LABELS[a]}
                </option>
              ))}
            </select>
            <select aria-label="How long it takes" value={filters.size} disabled={disabled} onChange={(e) => update({ size: e.target.value as Filters["size"] }, "size")} className={`${field} h-11`}>
              <option value="">Any length</option>
              {TASK_SIZES.map((s) => (
                <option key={s} value={s}>
                  {SIZE_TIME[s]} ({s})
                </option>
              ))}
            </select>
          </>
        )}
      </div>

      {filters.tab === "ideas" && tasks.length > 0 ? (
        <p className="pb-4 text-sm text-muted">A maintainer reads every idea. A +1 helps us choose; it doesn&apos;t decide.</p>
      ) : null}

      {pages.offline ? (
        <EmptyState title="The task board is offline right now">We couldn&apos;t load the tasks. Please try again in a few minutes.</EmptyState>
      ) : tasks.length === 0 ? (
        <EmptyState
          title={narrowed ? "No tasks match" : EMPTY[filters.tab].title}
          actions={
            <>
              {narrowed ? (
                <button type="button" className={buttonOutline} onClick={clear}>
                  Clear search and filters
                </button>
              ) : null}
              {filters.tab === "building" && !narrowed ? (
                <button type="button" className={buttonOutline} onClick={() => update({ tab: "open" }, "status")}>
                  See open tasks
                </button>
              ) : (
                <Link href="/tasks/suggest" className={buttonOutline}>
                  Suggest a task
                </Link>
              )}
            </>
          }
        >
          {narrowed ? "Try another word, or look at every task." : EMPTY[filters.tab].text}
        </EmptyState>
      ) : filters.tab === "open" ? (
        <OpenTasks tasks={tasks} />
      ) : (
        <TaskList tasks={tasks} />
      )}

      {pages.hasMore ? (
        <div className="mt-4 flex justify-center">
          <button type="button" onClick={pages.loadMore} disabled={pages.loading || disabled} className={buttonOutline}>
            {pages.loading ? "Loading…" : "Load more"}
          </button>
        </div>
      ) : null}

      {filters.tab === "open" && !pages.offline ? (
        <div className="mt-12 grid gap-8 border-t border-line pt-8 sm:grid-cols-2">
          <section className="grid content-start gap-1.5">
            <h2 className="font-semibold">You don&apos;t have to write code</h2>
            <p className="max-w-[46ch] text-[15px] text-muted">
              Found a bug, or missing something? <Link href="/tasks/suggest" className={textLink}>Suggest it</Link>. When a maintainer accepts your idea, it goes on the board with your name.
            </p>
          </section>
          <section className="grid content-start gap-1.5">
            <h2 className="font-semibold">Work with your coding agent</h2>
            <p className="max-w-[46ch] text-[15px] text-muted">
              Your agent can read this board and draft a plan for you to confirm. <Link href="/settings/tokens" className={textLink}>Connect it</Link>.
            </p>
          </section>
        </div>
      ) : null}
    </div>
  );
}

/** Small tasks first, under their own heading, so a newcomer sees where to start. */
function OpenTasks({ tasks }: { tasks: PublicTask[] }) {
  const groups = [
    { id: "small", title: "Good first tasks", text: "From an afternoon to a week of evenings.", tasks: tasks.filter(isSmall) },
    { id: "big", title: "Bigger pieces", text: "Two weeks or more. Ask in the thread if anything is unclear.", tasks: tasks.filter((t) => !isSmall(t)) },
  ].filter((g) => g.tasks.length > 0);
  return (
    <div className="grid gap-10">
      {groups.map((g) => (
        <section key={g.id} aria-labelledby={`open-${g.id}`} className="grid gap-3">
          <div className="flex flex-wrap items-baseline gap-x-3">
            <h2 id={`open-${g.id}`} className="text-lg font-semibold tracking-tight">
              {g.title}
            </h2>
            <p className="text-sm text-muted">{g.text}</p>
          </div>
          <TaskList tasks={g.tasks} />
        </section>
      ))}
    </div>
  );
}

// ─── My tasks ────────────────────────────────────────────────────────────────

const PROPOSAL_STATE: Record<MyProposal["status"], string> = { pending: "Pending", chosen: "Chosen", not_chosen: "Not chosen" };

/** Tasks I work on and proposals I sent (/tasks?mine=1). */
function MyTasks() {
  const { session } = useSession();
  const [tasks, setTasks] = useState<PublicTask[] | null>(null);
  const [proposals, setProposals] = useState<MyProposal[] | null>(null);
  const [failed, setFailed] = useState(false);
  const signedIn = session.status === "signed-in";

  useEffect(() => {
    if (!signedIn) return;
    let cancelled = false;
    // My tasks holds what I work on and my pending proposals; all proposals add the decided ones.
    void Promise.all([api<MyTasksData>("/contrib/me/tasks"), api<MyProposal[]>("/contrib/me/proposals")]).then(([t, p]) => {
      if (cancelled) return;
      setTasks(t.ok ? t.data.held : []);
      setProposals(p.ok ? p.data.filter((x) => !x.withdrawn) : t.ok ? t.data.proposals : []);
      setFailed(!t.ok && !p.ok);
    });
    return () => {
      cancelled = true;
    };
  }, [signedIn]);

  const me = session.status === "signed-in" ? session.me : null;

  return (
    <div className={`${container} pb-16`}>
      <div className="grid gap-2 pt-10 pb-6">
        <p className={eyebrow}>{me ? `Signed in as @${me.handle}` : "Contributors"}</p>
        <h1 className="text-4xl font-semibold tracking-tight">My tasks</h1>
        <p className="text-muted">Tasks you work on and proposals you sent.</p>
      </div>
      {session.status === "loading" ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !me ? (
        <div className="max-w-[460px] border border-line bg-paper p-6">
          <SignInPanel returnTo="/tasks?mine=1" heading={false} />
        </div>
      ) : tasks === null || proposals === null ? (
        <p className="text-sm text-muted">Loading your tasks…</p>
      ) : failed ? (
        <EmptyState title="We couldn't load your tasks">Please try again in a few minutes.</EmptyState>
      ) : tasks.length === 0 && proposals.length === 0 ? (
        <EmptyState
          title="You have no tasks yet"
          actions={
            <Link href="/tasks" className={buttonAccent}>
              Browse open tasks
            </Link>
          }
        >
          Pick an open task and send a proposal. It shows up here while a member reviews it.
        </EmptyState>
      ) : (
        <div className="grid gap-10">
          {tasks.length > 0 ? (
            <section aria-labelledby="mine-tasks" className="grid gap-3">
              <h2 id="mine-tasks" className="text-lg font-semibold">
                Working on
              </h2>
              <TaskList tasks={tasks} />
            </section>
          ) : null}
          <section aria-labelledby="mine-proposals" className="grid gap-3">
            <h2 id="mine-proposals" className="text-lg font-semibold">
              Your proposals
            </h2>
            {proposals.length === 0 ? (
              <p className="text-sm text-muted">No proposals right now.</p>
            ) : (
              <ul className="border border-line bg-paper">
                {proposals.map((p) => (
                  <li key={p.id} className="relative grid gap-1.5 border-t border-line px-5 py-4 first:border-t-0 hover:bg-subtle">
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted">
                      <span className="font-mono">{p.taskId}</span>
                      <span className="inline-flex items-center gap-1.5 text-ink">
                        <StatusDot state={p.status === "chosen" ? "assigned" : p.status === "pending" ? "proposed" : "closed"} />
                        {PROPOSAL_STATE[p.status]}
                      </span>
                      <span>{ETA_LABELS[p.eta]}</span>
                      <span>sent {formatDate(p.createdAt)}</span>
                    </span>
                    <Link href={`/tasks/${p.taskId}`} className="font-medium after:absolute after:inset-0">
                      {p.taskTitle}
                    </Link>
                    {p.status === "not_chosen" && p.declineNote ? (
                      <Note className="relative mt-1">
                        <b>Not chosen this time.</b> {p.declineNote} <span className="text-muted">Only you see this note.</span>
                      </Note>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
