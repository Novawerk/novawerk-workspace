// The single source of truth for every Postgres table in Novawerk.
// The website, the admin panel, the API and the agents all import from here.
// Change a table → `pnpm --filter @nw/db db:generate` → commit the new migration.

import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

// ─── People ──────────────────────────────────────────────────────────────────

/** `maintainer` runs Novawerk: the whole admin panel. Everyone else is a `member` (NB-ADR-0014). */
export const memberRole = pgEnum("member_role", ["member", "maintainer"]);

/**
 * One account for everyone (NB-ADR-0014). Everyone is a member; `role` = `maintainer` runs
 * Novawerk (the whole admin panel). Being on a project's team (`project_members`) is a
 * relationship, not a role: it gives "My projects" in the admin panel.
 *
 * Sign-in: GitHub (`githubId`), Google or an emailed code (`email`); an account can link more
 * than one. Working on a task needs GitHub linked (NB-ADR-0013). The profile is private until
 * `public` is on; `onWall` lets a public profile leave the contributors wall.
 *
 * `id` is text: older accounts keep their kebab handle (`haodong`), new ones get a uuid.
 * Deleting an account deletes this row: proposals, votes and tokens go with it, and tasks,
 * posts and Werk rows keep a null author ("a former member").
 */
export const members = pgTable("members", {
  id: text("id")
    .primaryKey()
    .default(sql`gen_random_uuid()::text`),
  displayName: text("display_name").notNull(),
  /**
   * Lower-cased, verified: the address that signs in with Google or an emailed code. Null for
   * a GitHub-only account. Never public.
   */
  email: text("email").unique(),
  role: memberRole("role").notNull().default("member"),
  joinedOn: date("joined_on"),
  /** Off: the account can't sign in (a member who left). */
  active: boolean("active").notNull().default(true),
  /** kebab-case, unique, shown as @handle; /u/<handle>. */
  handle: text("profile_handle").notNull().unique(),
  /** One line, up to 160 characters. */
  bio: text("profile_bio"),
  /** Markdown (bold, lists, links), up to 1500 characters. */
  about: text("about"),
  /** Up to 4 links. */
  links: jsonb("links").$type<string[]>().notNull().default([]),
  /** One of the six profile accent presets (PROFILE_ACCENTS in @nw/contracts). */
  accent: text("accent").notNull().default("green"),
  /** One of the banner presets (PROFILE_BANNERS). */
  banner: text("banner").notNull().default("plain"),
  avatarUrl: text("avatar_url"),
  /** Off: the profile page is hidden and the handle shows unlinked on tasks. Set only by its owner. */
  public: boolean("public_profile").notNull().default(false),
  /** Show a public profile on /contributors and in the README. */
  onWall: boolean("on_wall").notNull().default(true),
  /** GitHub's numeric user id: logins can change, this can't. */
  githubId: bigint("github_id", { mode: "number" }).unique(),
  githubLogin: text("github_login"),
  /**
   * GitHub's verified primary email, kept for notices only (when `email` is empty). Never a way
   * to sign in, never public; the owner sees it masked.
   */
  notifyEmail: text("notify_email"),
  /** When they ticked the pledge and DCO sign-off. */
  pledgeAcceptedAt: timestamp("pledge_accepted_at", { withTimezone: true }),
  /** Set by a maintainer (moderation): they can still sign in and read, but not write. */
  suspendedAt: timestamp("suspended_at", { withTimezone: true }),
  /** Why, for maintainers only. Cleared with the suspension. */
  suspendedReason: text("suspended_reason"),
  suspendedBy: text("suspended_by").references((): AnyPgColumn => members.id, { onDelete: "set null" }),
  lastSignInAt: timestamp("last_sign_in_at", { withTimezone: true }),
  /** Emails about replies on their posts and tasks. Settings; on by default. */
  notifyReplies: boolean("notify_replies").notNull().default(true),
  /** The 7-day inactivity reminder. Settings; on by default. */
  notifyReminders: boolean("notify_reminders").notNull().default(true),
  /** Sessions issued before this are refused: set on sign-out and when sign-in methods change. */
  sessionsRevokedAt: timestamp("sessions_revoked_at", { withTimezone: true }),
  /**
   * The welcome email (NB-ADR-0014) went out, or was settled without one (no address yet). Claimed
   * once, at the first sign-in, so it never goes twice. Accounts from before it are marked.
   */
  welcomeSentAt: timestamp("welcome_sent_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * One-time codes for signing in by email: members without a Google account, and contributors
 * without GitHub (`kind`). Only a hash is kept; a code lives 10 minutes, allows 5 tries, and
 * works once. A member's code never signs in a contributor, and the other way round.
 */
export const signInCodes = pgTable(
  "sign_in_codes",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    /** `member` or `contributor`. */
    kind: text("kind").notNull().default("member"),
    /** Lower-cased. */
    email: text("email").notNull(),
    codeHash: text("code_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("sign_in_codes_email_idx").on(t.email, t.createdAt)],
);

/**
 * Every suspension and lift, with who and why (maintainers only). members.suspended_* holds
 * the current one; this keeps the history.
 */
export const contributorModeration = pgTable(
  "contributor_moderation",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    contributorId: text("contributor_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    /** `suspended` or `unsuspended`. */
    action: text("action").notNull(),
    reason: text("reason").notNull(),
    memberId: text("member_id").references(() => members.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("contributor_moderation_contributor_idx").on(t.contributorId, t.createdAt)],
);

/**
 * Personal access tokens for agents and scripts (/settings/tokens, the MCP server). Only a hash
 * of the secret is kept; the secret shows once. Table only for now: the token API comes later.
 */
export const contributorTokens = pgTable(
  "contributor_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contributorId: text("contributor_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    /** Shown on everything the token does: "via agent · <name>". */
    name: text("name").notNull(),
    /** SHA-256 of the secret. */
    secretHash: text("secret_hash").notNull().unique(),
    /** The first characters of the secret, so the owner can tell tokens apart. */
    prefix: text("prefix").notNull(),
    /** TOKEN_SCOPES in @nw/contracts. */
    scopes: text("scopes").array().$type<string[]>().notNull().default(sql`'{}'::text[]`),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("contributor_tokens_contributor_idx").on(t.contributorId)],
);

/**
 * A maintainer let Claude run the admin side (the operator MCP server, NB-ADR-0015). One row per
 * "Allow" on the consent page: first the one-time code, then the refresh chain. No secret is
 * stored in the clear: the code is hashed, and refresh tokens are signed, not saved.
 */
export const operatorConnections = pgTable(
  "operator_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    /** SHA-256 of the authorization code. */
    codeHash: text("code_hash").notNull().unique(),
    codeExpiresAt: timestamp("code_expires_at", { withTimezone: true }).notNull(),
    codeUsedAt: timestamp("code_used_at", { withTimezone: true }),
    codeChallenge: text("code_challenge").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    /** Which refresh token of the chain is the live one; each refresh moves it on. */
    refreshSeq: integer("refresh_seq").notNull().default(0),
    refreshedAt: timestamp("refreshed_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("operator_connections_member_idx").on(t.memberId)],
);

/**
 * Everything the operator MCP server changed or tried to change, written before it runs. Holds
 * what was done and why, never the content (an email's text is in the outbox).
 */
export const operatorActions = pgTable(
  "operator_actions",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    connectionId: uuid("connection_id").references(() => operatorConnections.id, { onDelete: "set null" }),
    memberId: text("member_id").references(() => members.id, { onDelete: "set null" }),
    /** The catalogue entry, e.g. `POST /proposals/:id/choose`. */
    action: text("action").notNull(),
    /** The same with its ids filled in. */
    path: text("path").notNull(),
    /** The names of the fields sent, not their values. */
    fields: text("fields").array().notNull().default(sql`'{}'::text[]`),
    reason: text("reason").notNull(),
    /** The person's own words that allowed it, for actions that can't be undone. */
    approval: text("approval"),
    /** The HTTP status it ended with. Null: it never finished. */
    status: integer("status"),
    createdAt: createdAt(),
  },
  (t) => [index("operator_actions_created_idx").on(t.createdAt)],
);

// ─── Portfolio (shown on the website, edited in the admin panel) ─────────────

export const projectStatus = pgEnum("project_status", [
  "draft",
  "planning",
  "building",
  "launching",
  "launched",
  "archived",
]);

/** Statuses that appear on the public website. */
export const PUBLIC_PROJECT_STATUSES = ["planning", "building", "launching", "launched"] as const;

export type GalleryImage = { url: string; caption?: string };

export const projects = pgTable("projects", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  title: text("title").notNull(),
  tagline: text("tagline"),
  /** One or two sentences for the card. */
  description: text("description").notNull().default(""),
  /** Long-form Markdown for a future detail page. */
  body: text("body"),
  status: projectStatus("status").notNull().default("draft"),
  year: integer("year"),
  link: text("link"),
  coverUrl: text("cover_url"),
  gallery: jsonb("gallery").$type<GalleryImage[]>().notNull().default([]),
  featured: boolean("featured").notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(100),
  /**
   * Launch day ("T"). Planned while the project is launching, the real day once it launched.
   * The posts after launch (T+10, T+30, T+90) count from it.
   */
  launchDate: date("launch_date"),
  submissionId: uuid("submission_id").references(() => projectSubmissions.id, {
    onDelete: "set null",
  }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Who works on which project. `role` is free text: "Initiator", "Developer", "Design"… */
export const projectMembers = pgTable(
  "project_members",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.memberId] }),
    // "Which projects did this member start": the wall and initiator profiles.
    index("project_members_member_role_idx").on(t.memberId, t.role),
  ],
);

// ─── Project lifecycle ───────────────────────────────────────────────────────

/** Every status change of a project: its timeline, and where the post schedule counts from. */
export const projectStatusChanges = pgTable(
  "project_status_changes",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** Null when the project was created with `toStatus`. */
    fromStatus: projectStatus("from_status"),
    toStatus: projectStatus("to_status").notNull(),
    changedBy: text("changed_by").references(() => members.id, { onDelete: "set null" }),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("project_status_changes_project_idx").on(t.projectId, t.changedAt)],
);

/** One deliverable: an artifact, one named owner, what "done" means, a date. */
export const projectDeliverables = pgTable(
  "project_deliverables",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** The artifact, e.g. "Seed list of 20 restaurants". */
    title: text("title").notNull(),
    ownerId: text("owner_id").references(() => members.id, { onDelete: "set null" }),
    /** How we know it is done, e.g. "Public on Notion". */
    doneWhen: text("done_when"),
    dueOn: date("due_on"),
    /** Null while open. */
    doneOn: date("done_on"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("project_deliverables_project_idx").on(t.projectId)],
);

// ─── Posts (the public story of each project, drafted by the promo agent) ───

/**
 * The six moments of a project we post about (knowledge/community/promotion), and `custom`:
 * anything else (an open day, a call for builders, a thank-you), named by its `label`.
 */
export const postKind = pgEnum("post_kind", [
  "kickoff",
  "progress",
  "behind_the_scenes",
  "launch",
  "ten_day",
  "retro",
  "custom",
]);

export const postStatus = pgEnum("post_status", ["planned", "drafted", "approved", "published", "skipped"]);

/** What goes on the picture. Every field may be empty; the template leaves it out. */
export type PostCard = {
  eyebrow: string;
  headline: string;
  lede: string;
  points: string[];
  quote: { text: string; by: string };
  stats: { value: string; label: string }[];
  footer: string;
};

/** One language version of a post: the text for the platforms and the picture. */
export type PostCopy = { title: string; body: string; card: PostCard };

/**
 * Both native versions. Not translations of each other: each is written for its own readers.
 * A post in one language (`posts.langs`) leaves the other one empty.
 */
export type PostContent = { zh: PostCopy; en: PostCopy };

export type PostLang = "zh" | "en";

/** One of a post's own pictures: a photo, a screenshot, an image made with any tool. */
export type PostImage = {
  url: string;
  alt?: string;
  /** Only in this language's version (a picture with Chinese text on it, say). */
  lang?: PostLang;
};

/**
 * One public post: "Kiez Pantry · launch", "Kiez Pantry · week 4", "Open day". The promo agent
 * plans a project's lifecycle posts from its dates and drafts them; members add any other post
 * by hand, or write it in the repo (posts/, synced on merge). A member edits, approves, posts it
 * by hand and marks it published.
 */
export const posts = pgTable(
  "posts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Null for a post about Novawerk itself. */
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    kind: postKind("kind").notNull(),
    /** The name of a custom post ("Open day"). Lifecycle posts are named by their kind. */
    label: text("label"),
    /**
     * Which one of its kind: the week for progress posts, the day for retros (30, 90), a running
     * number for custom posts, else 0.
     */
    seq: integer("seq").notNull().default(0),
    dueOn: date("due_on").notNull(),
    status: postStatus("status").notNull().default("planned"),
    /** The language versions it has: both, or only one. */
    langs: text("langs").array().$type<PostLang[]>().notNull().default(sql`'{zh,en}'::text[]`),
    /** Where it goes. Null: the usual platforms for its kind. */
    platforms: text("platforms").array().$type<string[]>(),
    /** The template card is the first picture. Off: only its own pictures, or none. */
    withCard: boolean("with_card").notNull().default(true),
    /** Its own pictures, after the card, in order. Public URLs. */
    images: jsonb("images").$type<PostImage[]>().notNull().default([]),
    /** What a member tells the writer: this week's story, real quotes, real numbers. */
    brief: text("brief"),
    /** The photo on the card: the project's cover, one from its gallery, or one of its own pictures. */
    photoUrl: text("photo_url"),
    content: jsonb("content").$type<PostContent>(),
    /**
     * Posts written in the repo: their folder ("posts/2026-10-open-day"). The files are the
     * source: the sync on merge writes them here, and the admin panel doesn't edit them.
     */
    sourcePath: text("source_path").unique(),
    /** The folder's hash at the last sync. The sync rewrites a post only when its files changed. */
    sourceHash: text("source_hash"),
    /** The commit the last sync came from. */
    sourceCommit: text("source_commit"),
    /** Set when someone asks for a (new) draft; the promo agent clears it. */
    draftRequestedAt: timestamp("draft_requested_at", { withTimezone: true }),
    draftedAt: timestamp("drafted_at", { withTimezone: true }),
    /** Why the last draft failed. */
    draftError: text("draft_error"),
    approvedBy: text("approved_by").references(() => members.id, { onDelete: "set null" }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    /** When a member marked it posted. */
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("posts_project_kind_seq_key").on(t.projectId, t.kind, t.seq),
    index("posts_status_idx").on(t.status),
  ],
);

// ─── Intake (written by the website forms) ───────────────────────────────────

export const submissionStatus = pgEnum("submission_status", [
  "new",
  "discussing",
  "accepted",
  "declined",
]);

/** Someone pitches an idea they want to start at Novawerk. They become its Initiator. */
export const projectSubmissions = pgTable(
  "project_submissions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    projectName: text("project_name").notNull(),
    product: text("product").notNull(),
    userJourney: text("user_journey").notNull(),
    referencesAndInnovation: text("references_and_innovation").notNull(),
    team: text("team").notNull(),
    timeline: text("timeline").notNull(),
    links: text("links"),
    /** The CV they attached, in the private file store (`_resumes/…`). */
    resumePathname: text("resume_pathname"),
    /** The CV's file name as they picked it. */
    resumeName: text("resume_name"),
    consentAt: timestamp("consent_at", { withTimezone: true }).notNull(),
    aiSummary: text("ai_summary"),
    status: submissionStatus("status").notNull().default("new"),
    reviewerId: text("reviewer_id").references(() => members.id, { onDelete: "set null" }),
    notes: text("notes"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("project_submissions_status_idx").on(t.status)],
);

export const applicationStatus = pgEnum("application_status", [
  "new",
  "reviewing",
  "accepted",
  "declined",
]);

/** Someone wants to join the community as a Member. Not tied to a project. */
export const memberApplications = pgTable(
  "member_applications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    city: text("city"),
    /** PM, Developer, Design, Research, Marketing, Operations, Other */
    functions: text("functions").array().notNull().default([]),
    background: text("background").notNull(),
    motivation: text("motivation").notNull(),
    availability: text("availability").notNull(),
    links: text("links"),
    /** The CV they attached, in the private file store (`_resumes/…`). */
    resumePathname: text("resume_pathname"),
    /** The CV's file name as they picked it. */
    resumeName: text("resume_name"),
    /** When they accepted the privacy note. */
    consentAt: timestamp("consent_at", { withTimezone: true }).notNull(),
    aiSummary: text("ai_summary"),
    status: applicationStatus("status").notNull().default("new"),
    reviewerId: text("reviewer_id").references(() => members.id, { onDelete: "set null" }),
    /** The Member record created when the application is accepted. */
    memberId: text("member_id").references(() => members.id, { onDelete: "set null" }),
    notes: text("notes"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("member_applications_status_idx").on(t.status)],
);

// ─── Agent chats: the Intake Agent (/submit) and the admin assistant ─────────
// A visitor's conversation with the intake assistant, or a member's with the admin assistant
// (`agent` says which). Holds personal data (the chat transcript, the draft): the privacy
// notice must cover it.

export const agentSessionStatus = pgEnum("agent_session_status", ["open", "submitted"]);

export const agentSessions = pgTable("agent_sessions", {
  /** The visitor's only key to the conversation (kept in their browser). */
  id: uuid("id").primaryKey().defaultRandom(),
  /** Which agent runs it, e.g. `intake`. */
  agent: text("agent").notNull(),
  /** Rendered once at creation and never changed (keeps the model's prompt cache warm). */
  systemPrompt: text("system_prompt").notNull(),
  /** The pitch being drafted (IntakeDraft in @nw/contracts); old join-mode rows remain JSON. */
  draft: jsonb("draft").$type<unknown>().notNull(),
  status: agentSessionStatus("status").notNull().default("open"),
  userTurns: integer("user_turns").notNull().default(0),
  lastInputTokens: integer("last_input_tokens").notNull().default(0),
  /**
   * Cross-instance turn lock: set while a reply is streaming, cleared when it ends. Expires on
   * its own if an instance dies mid-turn. Serverless instances share no memory, so this lives here.
   */
  turnLockedUntil: timestamp("turn_locked_until", { withTimezone: true }),
  /** The row created when the visitor pressed Send. */
  submissionId: uuid("submission_id").references(() => projectSubmissions.id, { onDelete: "set null" }),
  applicationId: uuid("application_id").references(() => memberApplications.id, { onDelete: "set null" }),
  /** The member who owns the chat (`admin-assistant` sessions). Null for visitors' intake chats. */
  memberId: text("member_id").references(() => members.id, { onDelete: "cascade" }),
  /** The post a `post-writer` chat is about: one shared chat per post, for every member. */
  postId: uuid("post_id").references(() => posts.id, { onDelete: "cascade" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Append-only history, in the agent harness's provider-neutral message format. */
export const agentMessages = pgTable(
  "agent_messages",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => agentSessions.id, { onDelete: "cascade" }),
    turnId: text("turn_id").notNull(),
    payload: jsonb("payload").$type<unknown>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("agent_messages_session_idx").on(t.sessionId, t.id)],
);

/** One row per turn: every model request, tool call, usage and timing. For debugging. */
export const agentTraces = pgTable(
  "agent_traces",
  {
    /** The turn id. */
    id: text("id").primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => agentSessions.id, { onDelete: "cascade" }),
    payload: jsonb("payload").$type<unknown>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("agent_traces_session_idx").on(t.sessionId, t.createdAt)],
);

/**
 * The newsletter list, with double opt-in. Someone counts as subscribed only when
 * `confirmedAt` is set and `subscribed` is still true (`isConfirmedSubscriber`).
 */
export const newsletterSubscribers = pgTable("newsletter_subscribers", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  /** Lower-cased. */
  email: text("email").notNull().unique(),
  /**
   * False once they unsubscribe: the row stays as the "unsubscribed" marker, so we never email
   * them again. True on its own means nothing yet; it needs `confirmedAt`.
   */
  subscribed: boolean("subscribed").notNull().default(true),
  source: text("source").notNull().default("website"),
  /** When they clicked the link in the confirmation email. Null: pending. */
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  /** SHA-256 of the token in the latest confirmation email; the token itself is never stored. */
  confirmTokenHash: text("confirm_token_hash").unique(),
  confirmTokenExpiresAt: timestamp("confirm_token_expires_at", { withTimezone: true }),
  /** Rate limit on confirmation emails per address: the window's start and how many went out in it. */
  confirmWindowStartedAt: timestamp("confirm_window_started_at", { withTimezone: true }),
  confirmSendCount: integer("confirm_send_count").notNull().default(0),
  /** In every issue's unsubscribe link and List-Unsubscribe header. Never changes. */
  unsubscribeToken: uuid("unsubscribe_token").notNull().unique().defaultRandom(),
  createdAt: createdAt(),
});

/** Where-clause for the people we may send an issue to: confirmed and not unsubscribed. */
export const isConfirmedSubscriber = sql`${newsletterSubscribers.subscribed} and ${newsletterSubscribers.confirmedAt} is not null`;

/** `draft` → `sending` (a maintainer approved it; deliveries go out) → `sent` (nobody left). */
export const newsletterIssueStatus = pgEnum("newsletter_issue_status", ["draft", "sending", "sent"]);

/**
 * One newsletter issue. A maintainer writes it in the admin panel, sends a test to their own
 * novawerk.io inbox, then approves it once: that approval is the issue's outbox gate. It goes to
 * every confirmed subscriber (`isConfirmedSubscriber`) at the time of sending, each with their own
 * unsubscribe link. apps/api/src/newsletter-issues.ts.
 */
export const newsletterIssues = pgTable("newsletter_issues", {
  id: uuid("id").primaryKey().defaultRandom(),
  subject: text("subject").notNull(),
  /** Plain text. Blank lines make paragraphs; bare https links become links in the HTML part. */
  body: text("body").notNull(),
  status: newsletterIssueStatus("status").notNull().default("draft"),
  createdBy: text("created_by").references(() => members.id, { onDelete: "set null" }),
  approvedBy: text("approved_by").references(() => members.id, { onDelete: "set null" }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  /** When the last delivery went out. */
  sentAt: timestamp("sent_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const newsletterDeliveryStatus = pgEnum("newsletter_delivery_status", ["sending", "sent", "failed"]);

/**
 * One issue to one subscriber. The row is claimed (`sending`) before the email goes, and the pair
 * is unique, so a retried or resumed send never emails anyone twice. Deleted with the subscriber.
 */
export const newsletterDeliveries = pgTable(
  "newsletter_deliveries",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    issueId: uuid("issue_id")
      .notNull()
      .references(() => newsletterIssues.id, { onDelete: "cascade" }),
    subscriberId: integer("subscriber_id")
      .notNull()
      .references(() => newsletterSubscribers.id, { onDelete: "cascade" }),
    status: newsletterDeliveryStatus("status").notNull().default("sending"),
    /** Resend message id once sent. */
    providerMessageId: text("provider_message_id"),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("newsletter_deliveries_issue_subscriber_idx").on(t.issueId, t.subscriberId)],
);

// ─── Partners and money ──────────────────────────────────────────────────────

export const partnerStage = pgEnum("partner_stage", [
  "intro",
  "follow-up",
  "grant-ask",
  "renewal",
  "closed",
]);

/** Sponsor / partner CRM. Narrative history lives in records/partners/<id>.md. */
export const partners = pgTable(
  "partners",
  {
    /** Matches the record slug, e.g. `acme-foundation`. */
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    stage: partnerStage("stage").notNull().default("intro"),
    primaryContact: text("primary_contact"),
    primaryEmail: text("primary_email"),
    owner: text("owner").references(() => members.id, { onDelete: "set null" }),
    lastTouchAt: timestamp("last_touch_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("partners_owner_idx").on(t.owner)],
);

export const documentKind = pgEnum("document_kind", [
  "contract",
  "nda",
  "invoice",
  "receipt",
  "image",
  "other",
]);

/** Index of private files in Vercel Blob. The file itself never lives in the database. */
export const documents = pgTable(
  "documents",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    kind: documentKind("kind").notNull(),
    title: text("title").notNull(),
    r2Key: text("r2_key").notNull().unique(),
    owner: text("owner").references(() => members.id, { onDelete: "set null" }),
    counterparty: text("counterparty"),
    signedOn: date("signed_on"),
    /** A project's file: its team and admins can open it. Null for a member's own documents. */
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("documents_owner_idx").on(t.owner), index("documents_project_idx").on(t.projectId)],
);

export const ledgerDirection = pgEnum("ledger_direction", ["in", "out"]);

/** One row per money movement. Amounts are integer cents — never floats. */
export const financeLedger = pgTable(
  "finance_ledger",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    entryDate: date("entry_date").notNull(),
    direction: ledgerDirection("direction").notNull(),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    currency: text("currency").notNull().default("EUR"),
    category: text("category"),
    description: text("description"),
    owner: text("owner").references(() => members.id, { onDelete: "set null" }),
    partnerId: text("partner_id").references(() => partners.id, { onDelete: "set null" }),
    receiptDocumentId: integer("receipt_document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
  },
  (t) => [
    index("finance_ledger_entry_date_idx").on(t.entryDate),
    index("finance_ledger_partner_idx").on(t.partnerId),
  ],
);

// ─── Approvals ───────────────────────────────────────────────────────────────

export const outboxStatus = pgEnum("outbox_status", [
  "pending",
  "approved",
  "sent",
  "rejected",
  "failed",
]);

/**
 * Every email to someone outside Novawerk waits here until a member approves it.
 * `@nw/email.send()` only accepts an approved outbox row.
 */
export const outbox = pgTable(
  "outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    to: text("to").notNull(),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    /** Agent id that drafted it, e.g. `intake` or `sponsor-outreach`. */
    draftedBy: text("drafted_by").notNull(),
    /** What it is about, e.g. `project_submissions` + the row id. */
    relatedTable: text("related_table"),
    relatedId: text("related_id"),
    /** The Message-ID this email answers, so it lands in the same conversation. */
    inReplyTo: text("in_reply_to"),
    /** Which of our fixed templates this is, word for word (`pitch_accepted`, `pitch_declined`). Editing clears it. */
    template: text("template"),
    status: outboxStatus("status").notNull().default("pending"),
    approvedBy: text("approved_by").references(() => members.id, { onDelete: "set null" }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    /** Resend message id once sent. */
    providerMessageId: text("provider_message_id"),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [index("outbox_status_idx").on(t.status)],
);

// ─── Contributor task board ──────────────────────────────────────────────────
// Open tasks about our own software (site, admin, API, agents). docs/contributor-board-design.md
// and docs/architecture.md; the rules live in @nw/tasks.

/**
 * `draft` (members only) → `open` → `assigned` → `in_review` → `done`, or `closed`. Suggestions
 * start as `suggested` and end `open` / `assigned` (accepted), `declined` or `duplicate`.
 * "Has proposals" is not a state: it is `open` with pending proposals.
 */
export const taskStatus = pgEnum("task_status", [
  "draft",
  "suggested",
  "open",
  "assigned",
  "in_review",
  "done",
  "closed",
  "declined",
  "duplicate",
]);

/** S = 1, M = 3, L = 8, XL = 20 Werk (TASK_SIZE_WERK in @nw/contracts). */
export const taskSize = pgEnum("task_size", ["S", "M", "L", "XL"]);

/** A task a member wrote, or a contributor's suggestion: an improvement or a bug. */
export const taskKind = pgEnum("task_kind", ["task", "improvement", "bug"]);

/** `draft`: written by an agent with a token; it counts only once its person confirms it in the browser. */
export const proposalStatus = pgEnum("proposal_status", ["pending", "chosen", "not_chosen", "withdrawn", "draft"]);

/** One task, shown as `NW-<id>`. */
export const tasks = pgTable(
  "tasks",
  {
    /** The number in `NW-42`. */
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    kind: taskKind("kind").notNull().default("task"),
    title: text("title").notNull(),
    /** One line under the title. */
    summary: text("summary").notNull().default(""),
    /** What and why, Markdown. For a suggestion: what the contributor wrote. */
    body: text("body").notNull().default(""),
    /** "Done when" lines: the acceptance criteria. */
    criteria: jsonb("criteria").$type<string[]>().notNull().default([]),
    /** TASK_AREAS in @nw/contracts. Null on a suggestion until a member accepts it. */
    area: text("area"),
    /** Null on a suggestion until a member accepts it. */
    size: taskSize("size"),
    skills: text("skills").array().$type<string[]>().notNull().default(sql`'{}'::text[]`),
    repo: text("repo").notNull().default("Novawerk/novawerk-workspace"),
    status: taskStatus("status").notNull().default("draft"),
    assigneeId: text("assignee_id").references(() => members.id, { onDelete: "set null" }),
    assignedAt: timestamp("assigned_at", { withTimezone: true }),
    /** The assignee's last post, commit or PR event: tasks go back on the board after 14 idle days. */
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }),
    /** "I need a week more": once per assignment, pushes the release back 7 days. */
    extendedAt: timestamp("extended_at", { withTimezone: true }),
    prUrl: text("pr_url"),
    /** The member who reviews the PR. */
    reviewerId: text("reviewer_id").references(() => members.id, { onDelete: "set null" }),
    /** The contribution guide shown to the assignee (template + task notes), Markdown. */
    guideTemplate: text("guide_template"),
    /** Why a member closed it, or the note on a declined suggestion. Public. */
    closedReason: text("closed_reason"),
    /** Suggestions: who suggested it. Credit stays on the task for good. */
    suggestedBy: text("suggested_by").references(() => members.id, { onDelete: "set null" }),
    /** Suggestions: where in the product (SUGGESTION_WHERE), and an optional page or path. */
    where: text("where"),
    wherePath: text("where_path"),
    /** Suggestions: "I'd like to do this myself". */
    wantsIt: boolean("wants_it").notNull().default(false),
    /**
     * Suggestions: the screenshot in the PRIVATE store (`_suggestions/<contributor>/…`) until a
     * member triages it. Cleared then: copied to the public store on accept, deleted otherwise.
     */
    screenshotPathname: text("screenshot_pathname"),
    /** The public copy (metadata stripped), set when a member accepts the suggestion. */
    screenshotUrl: text("screenshot_url"),
    /** Suggestions: a member asked a question in the thread. */
    needsInfo: boolean("needs_info").notNull().default(false),
    duplicateOf: integer("duplicate_of").references((): AnyPgColumn => tasks.id, { onDelete: "set null" }),
    /** No new posts while set (moderation). */
    threadLockedAt: timestamp("thread_locked_at", { withTimezone: true }),
    createdByMemberId: text("created_by_member_id").references(() => members.id, { onDelete: "set null" }),
    /** When a suggestion was accepted: the "idea accepted" date on the wall. */
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    /** When the PR merged. */
    doneAt: timestamp("done_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("tasks_status_updated_idx").on(t.status, t.updatedAt),
    index("tasks_assignee_idx").on(t.assigneeId),
    index("tasks_suggested_by_idx").on(t.suggestedBy),
    // One upload belongs to one suggestion.
    uniqueIndex("tasks_screenshot_pathname_key").on(t.screenshotPathname).where(sql`${t.screenshotPathname} is not null`),
  ],
);

/**
 * A contributor's plan for a task. Public on the task; `declineNote` is only for the proposer.
 * One pending proposal per person and task; withdrawn ones stay as rows (they count towards
 * the daily limit).
 */
export const taskProposals = pgTable(
  "task_proposals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    contributorId: text("contributor_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    /** What you'll change. */
    approach: text("approach").notNull(),
    /** How you'll test it. */
    testing: text("testing").notNull().default(""),
    /** PROPOSAL_ETAS: a few days, about a week, two weeks. */
    eta: text("eta").notNull(),
    status: proposalStatus("status").notNull().default("pending"),
    /** Private to the proposer. */
    declineNote: text("decline_note"),
    decidedBy: text("decided_by").references(() => members.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    viaTokenId: uuid("via_token_id").references(() => contributorTokens.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("task_proposals_task_idx").on(t.taskId, t.createdAt),
    index("task_proposals_contributor_idx").on(t.contributorId, t.createdAt),
    uniqueIndex("task_proposals_one_pending_key")
      .on(t.taskId, t.contributorId)
      .where(sql`${t.status} = 'pending'`),
  ],
);

/**
 * The discussion on a task: posts and one level of replies. A member or a contributor writes
 * each one; both null is a former contributor. Hidden posts keep their row and lose their text
 * in every public response.
 */
export const taskPosts = pgTable(
  "task_posts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    /** The post this one replies to. Replies have no replies. */
    parentId: uuid("parent_id").references((): AnyPgColumn => taskPosts.id, { onDelete: "cascade" }),
    authorContributorId: text("author_contributor_id").references(() => members.id, { onDelete: "set null" }),
    authorMemberId: text("author_member_id").references(() => members.id, { onDelete: "set null" }),
    body: text("body").notNull(),
    /** Written through a personal access token: "via agent · <token name>". */
    viaTokenId: uuid("via_token_id").references(() => contributorTokens.id, { onDelete: "set null" }),
    hiddenAt: timestamp("hidden_at", { withTimezone: true }),
    hiddenBy: text("hidden_by").references(() => members.id, { onDelete: "set null" }),
    /** Why a member hid it. Members only: the public sees "Hidden by Novawerk: off-topic or spam". */
    hiddenReason: text("hidden_reason"),
    /** A member looked at its reports and kept it: reports from before this leave the Reported queue. */
    reportsClearedAt: timestamp("reports_cleared_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("task_posts_task_idx").on(t.taskId, t.createdAt),
    index("task_posts_author_idx").on(t.authorContributorId, t.createdAt),
  ],
);

/** +1 on a suggestion: one per contributor and task. Kept read-only after triage. */
export const taskVotes = pgTable(
  "task_votes",
  {
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    contributorId: text("contributor_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.taskId, t.contributorId] }), index("task_votes_contributor_idx").on(t.contributorId)],
);

/** Every transition of a task (who, when, from, to, note): the public timeline. */
export const taskEvents = pgTable(
  "task_events",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    /** TASK_EVENT_KINDS in @nw/contracts. */
    kind: text("kind").notNull(),
    fromStatus: taskStatus("from_status"),
    toStatus: taskStatus("to_status"),
    actorContributorId: text("actor_contributor_id").references(() => members.id, { onDelete: "set null" }),
    actorMemberId: text("actor_member_id").references(() => members.id, { onDelete: "set null" }),
    /**
     * The contributor the event is about: the one who got or lost the task, whose suggestion
     * was decided, who earned the Werk. Notices go to them. Never shown publicly.
     */
    subjectContributorId: text("subject_contributor_id").references(() => members.id, { onDelete: "set null" }),
    /** Public, except on MEMBER_ONLY_EVENT_KINDS (@nw/contracts). */
    note: text("note"),
    prUrl: text("pr_url"),
    /** Done through a personal access token: "via agent · <token name>". */
    viaTokenId: uuid("via_token_id").references(() => contributorTokens.id, { onDelete: "set null" }),
    /**
     * Machine-readable details for whoever reads the event (the notice emails), e.g. an
     * inactivity_reminder's `{ idleSince, releaseAt }` (ISO). Not in public responses.
     */
    data: jsonb("data").$type<Record<string, string | number | boolean | null>>(),
    createdAt: createdAt(),
  },
  (t) => [index("task_events_task_idx").on(t.taskId, t.id)],
);

/** "Report" on a post: one per contributor and post. Members see them in admin → Discussions. */
export const postReports = pgTable(
  "post_reports",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    postId: uuid("post_id")
      .notNull()
      .references(() => taskPosts.id, { onDelete: "cascade" }),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    contributorId: text("contributor_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    /** Optional, up to 500 characters. Members only. */
    reason: text("reason"),
    createdAt: createdAt(),
  },
  (t) => [unique("post_reports_post_contributor_key").on(t.postId, t.contributorId), index("post_reports_task_idx").on(t.taskId)],
);

/**
 * GitHub webhook deliveries (X-GitHub-Delivery), so a redelivery does nothing twice. A row
 * without `handledAt` is in progress; one whose handling died (no `handledAt` after 10 minutes)
 * can be claimed again by a redelivery. Kept 30 days (/cron/github-sync).
 */
export const githubDeliveries = pgTable("github_deliveries", {
  id: text("id").primaryKey(),
  event: text("event").notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  handledAt: timestamp("handled_at", { withTimezone: true }),
});

/**
 * Werk: recognition for merged work, never money. Append-only: a merge adds one row per task
 * and PR (the unique key makes a second award fail), and a member's change is a new row with a
 * reason the contributor sees. Nothing updates or deletes a row (@nw/tasks has no way to).
 */
export const werkLedger = pgTable(
  "werk_ledger",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    /** Null once the contributor deleted their account. */
    contributorId: text("contributor_id").references(() => members.id, { onDelete: "set null" }),
    delta: integer("delta").notNull(),
    reason: text("reason").notNull(),
    taskId: integer("task_id").references(() => tasks.id, { onDelete: "set null" }),
    /** The merged PR's URL. Null for a member's adjustment. */
    pr: text("pr"),
    /** The member who made an adjustment. Null for an award from a merge. */
    byMemberId: text("by_member_id").references(() => members.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    unique("werk_ledger_task_pr_key").on(t.taskId, t.pr),
    index("werk_ledger_contributor_idx").on(t.contributorId, t.createdAt),
  ],
);

export const contributorNoticeStatus = pgEnum("contributor_notice_status", [
  "pending",
  "sending",
  "sent",
  "skipped",
  "failed",
]);

/**
 * Emails to contributors about their own account and tasks (NB-ADR-0013), one row per notice
 * and recipient. GET /cron/contributor-notices fills it from task events, posts and proposals,
 * then sends. `key` is unique, so a notice is queued once; a row is claimed
 * (`pending` → `sending`) before it is sent and Resend gets an idempotency key, so it is sent at
 * most once. Finished rows are pruned after 30 days.
 */
export const contributorNotices = pgTable(
  "contributor_notices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Where it came from, e.g. `event:812`, `post:<id>:<recipient>`, `reminder:42:<ms>`. */
    key: text("key").notNull().unique(),
    /** CONTRIBUTOR_NOTICE_KINDS in @nw/contracts. */
    kind: text("kind").notNull(),
    /** Null only for `account_deleted`, whose account is gone. */
    contributorId: text("contributor_id").references(() => members.id, { onDelete: "cascade" }),
    taskId: integer("task_id").references(() => tasks.id, { onDelete: "cascade" }),
    /** What the template needs besides the task: a member's note, Werk, a date. */
    data: jsonb("data").$type<Record<string, string | number | boolean | null>>().notNull().default({}),
    /** `account_deleted` only: the address, kept until that one email is sent, then cleared. */
    toEmail: text("to_email"),
    status: contributorNoticeStatus("status").notNull().default("pending"),
    /** Why it was skipped or failed, e.g. `no_address`, `suspended`, `turned_off`. */
    reason: text("reason"),
    attempts: integer("attempts").notNull().default(0),
    /** When a run claimed it (`sending`). A row still `sending` 15 minutes later is swept to `failed`. */
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    providerMessageId: text("provider_message_id"),
    createdAt: createdAt(),
  },
  (t) => [
    index("contributor_notices_status_idx").on(t.status, t.createdAt),
    index("contributor_notices_recipient_idx").on(t.contributorId, t.taskId, t.kind, t.sentAt),
  ],
);

/**
 * Task board news for the team's room in Novawerk Chat (apps/api/src/chat-notices.ts): a plan
 * waiting for a maintainer, an S task the system gave away, a PR to review, a suggestion to
 * triage. GET /cron/chat-notices fills it from proposals, task events and suggestions, then posts
 * each row once through the chat's bot. `key` is unique, so a row is queued once; finished rows
 * are pruned after 30 days. `body` holds only the task number, its title, a handle and links.
 */
export const chatNotices = pgTable(
  "chat_notices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Where it came from, e.g. `proposal:<id>`, `event:812`, `suggestion:42`. */
    key: text("key").notNull().unique(),
    /** CHAT_NOTICE_KINDS in apps/api/src/chat-notices.ts. */
    kind: text("kind").notNull(),
    taskId: integer("task_id").references(() => tasks.id, { onDelete: "cascade" }),
    /** The message as the room shows it (HTML: plain text and links). */
    body: text("body").notNull(),
    /** pending → sending → sent, or failed after MAX_SEND_ATTEMPTS. */
    status: contributorNoticeStatus("status").notNull().default("pending"),
    reason: text("reason"),
    attempts: integer("attempts").notNull().default(0),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("chat_notices_status_idx").on(t.status, t.createdAt)],
);

// ─── Usage analytics ─────────────────────────────────────────────────────────

/**
 * Anonymous usage events. `web` rows come from the browser (POST /public/events), `api` rows
 * from the API itself (chats started and sent, agent turns, forms received). No IP, no user
 * agent, nothing a visitor typed: the event catalog is in @nw/contracts and docs/analytics.md.
 * Deleted after ANALYTICS_RETENTION_MONTHS (apps/api, privacy notice).
 */
export const analyticsEvents = pgTable(
  "analytics_events",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    name: text("name").notNull(),
    /** `web` or `api`. */
    source: text("source").notNull(),
    /** Random per page load and never stored in the browser. Null for `api` events. */
    visitId: uuid("visit_id"),
    path: text("path"),
    /** Host of an external referring site, e.g. `news.ycombinator.com`. */
    referrer: text("referrer"),
    /** `mobile` or `desktop`, read from the user agent (which is not stored). */
    device: text("device"),
    /** ISO 3166-1 country, e.g. `DE`, from Vercel's IP geolocation. The IP is not stored. */
    country: text("country"),
    /** ISO 3166-2 region, e.g. `DE-BE`. No city. */
    region: text("region"),
    props: jsonb("props").$type<Record<string, string | number | boolean | null>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("analytics_events_name_created_idx").on(t.name, t.createdAt)],
);

// ─── Row types ───────────────────────────────────────────────────────────────

export type Member = typeof members.$inferSelect;
export type NewMember = typeof members.$inferInsert;
export type Project = typeof projects.$inferSelect;
export type NewProject = typeof projects.$inferInsert;
export type ProjectMember = typeof projectMembers.$inferSelect;
export type ProjectStatusChange = typeof projectStatusChanges.$inferSelect;
export type ProjectDeliverable = typeof projectDeliverables.$inferSelect;
export type NewProjectDeliverable = typeof projectDeliverables.$inferInsert;
export type Post = typeof posts.$inferSelect;
export type NewPost = typeof posts.$inferInsert;
export type ProjectSubmission = typeof projectSubmissions.$inferSelect;
export type NewProjectSubmission = typeof projectSubmissions.$inferInsert;
export type MemberApplication = typeof memberApplications.$inferSelect;
export type NewMemberApplication = typeof memberApplications.$inferInsert;
export type AgentSession = typeof agentSessions.$inferSelect;
export type NewAgentSession = typeof agentSessions.$inferInsert;
export type AgentMessage = typeof agentMessages.$inferSelect;
export type AgentTrace = typeof agentTraces.$inferSelect;
export type NewsletterSubscriber = typeof newsletterSubscribers.$inferSelect;
export type NewsletterIssue = typeof newsletterIssues.$inferSelect;
export type NewsletterDelivery = typeof newsletterDeliveries.$inferSelect;
export type Partner = typeof partners.$inferSelect;
export type NewPartner = typeof partners.$inferInsert;
export type Document = typeof documents.$inferSelect;
export type SignInCode = typeof signInCodes.$inferSelect;
export type NewDocument = typeof documents.$inferInsert;
export type FinanceEntry = typeof financeLedger.$inferSelect;
export type NewFinanceEntry = typeof financeLedger.$inferInsert;
export type OutboxEmail = typeof outbox.$inferSelect;
export type NewOutboxEmail = typeof outbox.$inferInsert;
export type AnalyticsEvent = typeof analyticsEvents.$inferSelect;
export type ContributorToken = typeof contributorTokens.$inferSelect;
export type OperatorConnection = typeof operatorConnections.$inferSelect;
export type OperatorAction = typeof operatorActions.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type NewTask = typeof tasks.$inferInsert;
export type TaskProposal = typeof taskProposals.$inferSelect;
export type TaskPost = typeof taskPosts.$inferSelect;
export type TaskVote = typeof taskVotes.$inferSelect;
export type TaskEvent = typeof taskEvents.$inferSelect;
export type WerkEntry = typeof werkLedger.$inferSelect;
export type PostReport = typeof postReports.$inferSelect;
export type ContributorNotice = typeof contributorNotices.$inferSelect;
export type ChatNotice = typeof chatNotices.$inferSelect;
export type NewAnalyticsEvent = typeof analyticsEvents.$inferInsert;
