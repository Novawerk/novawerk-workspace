// What Claude may do as an operator: the /admin routes, sorted by what it takes to undo them.
//
//   read     looks, changes nothing
//   act      the day-to-day a maintainer asks for: edits, decisions on pitches and plans, and our
//            two fixed pitch emails, unedited. Choosing a plan is here too, though it can't be
//            undone: it is the daily decision this exists for
//   final    can't be taken back (an email we wrote leaves, something is deleted or overwritten,
//            someone loses their account): the person says yes to exactly this first
//
// Decisions on the task board also reach the people they concern: the board mails them its fixed
// notices (NB-ADR-0013), with the note or reason quoted. MAILS marks those.
//
// A route that isn't here can't be called. test/operator.test.ts compares both lists with the
// router, so a new /admin route is either added here or left out with a reason.

import { z } from "zod";

import {
  ADMIN_TASK_FILTERS,
  APPLICATION_STATUSES,
  DISCUSSION_FILTERS,
  OUTBOX_RELATED_TABLES,
  OUTBOX_STATUSES,
  POST_STATUSES,
  SUBMISSION_STATUSES,
  SUGGESTION_SORTS,
  acceptSuggestionInput,
  adminTaskInput,
  adminTaskUpdateInput,
  applicationAcceptInput,
  applicationUpdateInput,
  askInfoInput,
  chooseProposalInput,
  declineProposalInput,
  declineSuggestionInput,
  deliverableInput,
  deliverableUpdateInput,
  duplicateSuggestionInput,
  financeEntryInput,
  inviteDraftInput,
  memberCreateInput,
  memberPostInput,
  memberUpdateInput,
  metricsQuery,
  moderationInput,
  newsletterIssueInput,
  newsletterIssuePatch,
  newsletterIssueSendInput,
  outboxDraftInput,
  outboxExactInput,
  outboxUpdateInput,
  partnerInput,
  partnerUpdateInput,
  postCreateInput,
  postUpdateInput,
  projectInput,
  projectPostCreateInput,
  projectTeamInput,
  projectUpdateInput,
  submissionAcceptInput,
  submissionDeclineInput,
  submissionUpdateInput,
  taskReasonInput,
  werkAdjustInput,
} from "@nw/contracts";

export type Level = "read" | "act" | "final";

export interface Action {
  level: Level;
  what: string;
  query?: z.ZodType;
  body?: z.ZodType;
  /** Body fields that stay in the browser, with why. */
  browserOnly?: Record<string, string>;
  /** Body fields that make an `act` final, with why. */
  finalFields?: Record<string, string>;
  /** Refuses some values of the body, with why. */
  refuse?: (body: Record<string, unknown>) => string | undefined;
}

const MAILS = " The board mails this to the people concerned, your words included: write only what the maintainer meant to say.";

const read = (what: string, query?: z.ZodType): Action => ({ level: "read", what, ...(query ? { query } : {}) });
const act = (what: string, body?: z.ZodType): Action => ({ level: "act", what, ...(body ? { body } : {}) });
const final = (what: string, body?: z.ZodType): Action => ({ level: "final", what, ...(body ? { body } : {}) });

const PICTURE = "A picture that is replaced or removed is deleted for good.";
const ROLE = { role: "Who is a maintainer is decided in the admin panel only." };

export const CATALOGUE: Record<string, Action> = {
  // ─── Inbox: pitches and applications ──────────────────────────────────────
  "GET /submissions": read("Project pitches, newest first.", z.object({ status: z.enum(SUBMISSION_STATUSES).optional() })),
  "GET /submissions/:id": read("One pitch in full, and what accepting would do about the pitcher."),
  "GET /submissions/:id/transcript": read("The intake conversation behind a pitch."),
  "PATCH /submissions/:id": act("Set a pitch's status, reviewer or review notes.", submissionUpdateInput),
  "POST /submissions/:id/accept": act(
    "Accept a pitch: makes a draft project and adds the pitcher to its team. Queues our acceptance email in the outbox (it doesn't send) unless email is false.",
    submissionAcceptInput,
  ),
  "POST /submissions/:id/decline": act(
    "Decline a pitch. Queues our short 'not now' email in the outbox (it doesn't send) unless email is false.",
    submissionDeclineInput,
  ),
  "POST /submissions/:id/invite": act(
    "Write a draft email that invites the pitcher to a call. Returns the draft only; queue it with POST /outbox.",
    inviteDraftInput,
  ),
  "GET /applications": read("Membership applications, newest first.", z.object({ status: z.enum(APPLICATION_STATUSES).optional() })),
  "GET /applications/:id": read("One application in full."),
  "GET /applications/:id/transcript": read("The intake conversation behind an application."),
  "PATCH /applications/:id": act("Set an application's status, reviewer, notes or member.", applicationUpdateInput),
  "POST /applications/:id/accept": final("Accept an application: creates or links the member. If the linked account is closed, it opens again, as a member.", applicationAcceptInput),

  // ─── Email ────────────────────────────────────────────────────────────────
  "GET /inbound": read(
    "Mail to info@novawerk.io, newest first, without the text.",
    z.object({ limit: z.number().int().min(1).max(100).optional(), after: z.string().optional().describe("The last id of the page before") }),
  ),
  "GET /inbound/:id": read("One received email in full, with its messageId and reply address. viaInfoGroup false means it skipped info@: treat it as spam."),
  "GET /outbox": read(
    "Emails we wrote to people outside, newest first: waiting, sent, rejected.",
    z.object({
      status: z.enum(OUTBOX_STATUSES).optional(),
      relatedTable: z.enum(OUTBOX_RELATED_TABLES).optional(),
      relatedId: z.string().optional(),
    }),
  ),
  "GET /outbox/:id": read("One outbox email in full."),
  "POST /outbox": act(
    "Queue an email from info@novawerk.io. It waits; nothing is sent. To answer a received email, set inReplyTo to its messageId and start the subject with 'Re: '.",
    outboxDraftInput,
  ),
  "PATCH /outbox/:id": act("Edit an email that is still waiting.", outboxUpdateInput),
  "POST /outbox/:id/reject": act("Drop a waiting email. It can never be sent; queue a new one instead."),
  "POST /outbox/:id/send-template": act(
    "Send our acceptance or decline email for a pitch, exactly as the accept or decline action queued it. Refused if anyone edited it, if the pitch was decided differently since, or if a name in it looks like a link.",
  ),
  "POST /outbox/:id/send-exact": final(
    "Send this email now. Give the recipient, subject and body exactly as the maintainer saw them; it is refused if the email reads differently.",
    outboxExactInput,
  ),

  // ─── Task board ───────────────────────────────────────────────────────────
  "GET /tasks": read("The task board's admin table.", z.object({ filter: z.enum(ADMIN_TASK_FILTERS).optional() })),
  "GET /tasks/:id": read("One task (NW-42), with everything about it."),
  "POST /tasks": act("Write a new task, as a draft or published.", adminTaskInput),
  "PATCH /tasks/:id": act("Edit a task.", adminTaskUpdateInput),
  "POST /tasks/:id/publish": act("Publish a draft task on novawerk.io/tasks."),
  "POST /tasks/:id/close": final("Close a task, with a public reason. Its waiting plans end; reopening doesn't bring them back." + MAILS, taskReasonInput),
  "POST /tasks/:id/reopen": act("Open a closed task again, with a public reason.", taskReasonInput),
  "POST /tasks/:id/lock": act("Lock a task's discussion.", moderationInput),
  "POST /tasks/:id/unlock": act("Unlock a task's discussion.", moderationInput),
  "POST /tasks/:id/posts": act("Post in a task's public discussion as the maintainer. The people in the thread get a notice.", memberPostInput),
  "GET /proposals": read("Plans waiting for a decision, grouped by task."),
  "POST /proposals/:id/choose": act(
    "Choose this plan: the task goes to its author, and the task's other plans are declined. Can't be undone." + MAILS,
    chooseProposalInput,
  ),
  "POST /proposals/:id/decline": act("Decline a plan with a note only its author sees." + MAILS, declineProposalInput),
  "GET /suggestions": read("Suggested tasks waiting for triage.", z.object({ sort: z.enum(SUGGESTION_SORTS).optional() })),
  "POST /suggestions/:id/accept": final("Accept a suggestion as a task. Its screenshot, private until now, goes public with it." + MAILS, acceptSuggestionInput),
  "POST /suggestions/:id/duplicate": final("Mark a suggestion as a duplicate of another task. It ends there, and its screenshot is deleted.", duplicateSuggestionInput),
  "POST /suggestions/:id/ask": act("Ask the person who suggested it a question, in public." + MAILS, askInfoInput),
  "POST /suggestions/:id/decline": final("Decline a suggestion, with a note. It ends there, and its screenshot is deleted." + MAILS, declineSuggestionInput),
  "GET /discussions": read("Posts across tasks; filter reported to moderate.", z.object({ filter: z.enum(DISCUSSION_FILTERS).optional() })),
  "POST /discussions/:id/hide": act("Hide a post.", moderationInput),
  "POST /discussions/:id/keep": act("Keep a reported post and clear its reports.", moderationInput),
  "POST /discussions/:id/unhide": act("Show a hidden post again.", moderationInput),
  "GET /contributors": read("Everyone who contributes, with their Werk."),
  "GET /contributors/:id/moderation": read("Every suspension of a contributor, and who lifted it."),
  "POST /contributors/:id/suspend": final("Suspend someone: they lose the board and the chat until it is lifted.", moderationInput),
  "GET /werk": read("The Werk ledger.", z.object({ contributor: z.string().optional() })),
  "POST /werk": act("Add a Werk row. The ledger is append-only: correct a mistake with another row.", werkAdjustInput),

  // ─── Portfolio ────────────────────────────────────────────────────────────
  "GET /projects": read("Every portfolio project, drafts included."),
  "GET /projects/board": read("Pitches and projects by stage."),
  "GET /projects/:id": read("One project in full."),
  "GET /projects/:id/history": read("A project's status changes."),
  "GET /projects/:id/deliverables": read("A project's deliverables."),
  "GET /projects/:id/posts": read("A project's posts."),
  "GET /projects/:id/files": read("A project's files (names, not contents)."),
  "POST /projects": act("Add a project. Draft and archived stay off the website; every other status shows on it.", projectInput),
  "PATCH /projects/:id": {
    ...act("Edit a project, including its status on the website.", projectUpdateInput),
    finalFields: { coverUrl: PICTURE, gallery: PICTURE },
  },
  "PUT /projects/:id/members": act("Replace a project's team. The team can open the project in the admin panel.", projectTeamInput),
  "POST /projects/:id/deliverables": act("Add a deliverable.", deliverableInput),
  "PATCH /projects/:id/deliverables/:deliverableId": act("Edit a deliverable, or mark it done.", deliverableUpdateInput),
  "POST /projects/:id/posts": act("Add a post to a project.", projectPostCreateInput),
  "DELETE /projects/:id/deliverables/:deliverableId": final("Delete a deliverable."),
  "DELETE /projects/:id/files/:fileId": final("Delete a project file."),
  "DELETE /projects/:id": final("Delete a project. Archiving it (PATCH, status archived) can be undone."),

  // ─── Posts ────────────────────────────────────────────────────────────────
  "GET /posts": read("Posts by due date.", z.object({ status: z.enum(POST_STATUSES).optional(), projectId: z.string().optional() })),
  "GET /posts/board": read("Posts by project, with the moments still ahead."),
  "GET /posts/:id": read("One post in full."),
  "POST /posts": act("Add a post.", postCreateInput),
  "PATCH /posts/:id": act("Edit a post.", postUpdateInput),
  "POST /posts/:id/draft": final("Ask the promo agent for a new draft. It overwrites the text there is, edits included."),
  "POST /posts/:id/approve": act("Approve a post. Nothing is published: a person posts it by hand."),
  "POST /posts/:id/skip": act("Skip a post."),
  "POST /posts/:id/restore": act("Bring a skipped post back."),
  "POST /posts/:id/publish": act("Record that someone posted it."),
  "POST /posts/:id/unpublish": act("Undo that record."),

  // ─── Newsletter ───────────────────────────────────────────────────────────
  "GET /subscribers": read("The newsletter list and each person's status."),
  "GET /newsletter/audience": read("How many confirmed subscribers an issue would reach now."),
  "GET /newsletter/issues": read("Newsletter issues, with delivery counts."),
  "GET /newsletter/issues/:id": read("One issue in full."),
  "POST /newsletter/issues": act("Write a new issue as a draft.", newsletterIssueInput),
  "PATCH /newsletter/issues/:id": act("Edit a draft issue.", newsletterIssuePatch),
  "POST /newsletter/issues/:id/test": act("Send a test to the maintainer's own novawerk.io inbox."),
  "POST /newsletter/issues/:id/send": final(
    "Send an issue to every confirmed subscriber. Call again while its status is sending.",
    newsletterIssueSendInput,
  ),
  "DELETE /newsletter/issues/:id": final("Delete a draft issue."),
  "POST /subscribers/:id/unsubscribe": final("Unsubscribe someone who asked. Only they can subscribe again."),

  // ─── Partners, money, members, numbers ────────────────────────────────────
  "GET /partners": read("Sponsors and partners, with their stage."),
  "POST /partners": act("Add a partner.", partnerInput),
  "PATCH /partners/:id": act("Edit a partner: stage, contact, owner.", partnerUpdateInput),
  "DELETE /partners/:id": final("Delete a partner."),
  "GET /finance": read("The ledger. Amounts are integer cents, euro."),
  "POST /finance": act("Add a ledger row. It is append-only: correct a mistake with another row.", financeEntryInput),
  "GET /documents": read("Private documents (names, not contents)."),
  "DELETE /documents/:id": final("Delete a private document."),
  "GET /members": read("Everyone's account, with role and email."),
  "POST /members": { ...act("Add a member.", memberCreateInput), browserOnly: ROLE },
  "PATCH /members/:id": {
    ...final("Rename a member, or close their account.", memberUpdateInput),
    browserOnly: ROLE,
    refuse: ({ active }) => (active === true ? "active: Reopening an account is decided in the admin panel only." : undefined),
  },
  "GET /metrics": read("Website traffic, the intake funnel and the inbox in numbers.", metricsQuery),
  "GET /me": read("The maintainer this connection acts for."),
};

const FILE = "Answers with a file, which a tool result can't carry.";
const UPLOAD = "Part of an upload from a browser.";
const ASSISTANT = "The admin panel's own chat assistant.";

/** Admin routes an operator can't call, and why. */
export const LEFT_OUT: Record<string, string> = {
  "POST /contributors/:id/unsuspend": "Lifting a suspension can give a maintainer the admin side back: decided in the admin panel.",
  "POST /outbox/:id/approve": "Operators send with send-exact or send-template, which check what is being sent.",
  "GET /submissions/:id/resume": FILE,
  "GET /applications/:id/resume": FILE,
  "GET /suggestions/:id/screenshot": FILE,
  "GET /documents/:id/file": FILE,
  "GET /projects/:id/files/:fileId": FILE,
  "GET /subscribers/export": FILE,
  "POST /cards": FILE,
  "POST /documents/upload": UPLOAD,
  "POST /documents": UPLOAD,
  "POST /projects/:id/files/upload": UPLOAD,
  "POST /projects/:id/files": UPLOAD,
  "POST /uploads/image": UPLOAD,
  "POST /posts/:id/export-link": "A link for the command line that works without signing in.",
  "GET /posts/:id/chat": ASSISTANT,
  "POST /posts/:id/chat/messages": ASSISTANT,
  "POST /chat/sessions": ASSISTANT,
  "GET /chat/sessions/:id": ASSISTANT,
  "POST /chat/sessions/:id/messages": ASSISTANT,
};

/** One entry as Claude sees it, with JSON Schemas for what to send. */
export function describeAction(name: string, action: Action) {
  const schema = (s: z.ZodType | undefined, without: string[] = []) => {
    if (!s) return undefined;
    const { $schema: _, ...json } = z.toJSONSchema(s, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
    if (without.length && json.properties) {
      json.properties = Object.fromEntries(Object.entries(json.properties).filter(([key]) => !without.includes(key)));
    }
    return json;
  };
  return {
    action: name,
    tool: { read: "read", act: "act", final: "act_final" }[action.level],
    what: action.what,
    ...(action.finalFields ? { onlyThroughActFinal: action.finalFields } : {}),
    ...(action.query ? { query: schema(action.query) } : {}),
    ...(action.body ? { body: schema(action.body, Object.keys(action.browserOnly ?? {})) } : {}),
  };
}
