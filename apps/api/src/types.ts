import type { AiCheckDeps } from "./ai-check/routes.js";
import type { AgentHooks, ModelProvider } from "@nw/agent-harness";
import type { Database, Member } from "@nw/db";
import type { Files } from "@nw/object-store";
import type { CardFontLoader } from "@nw/promo/cards";
import type { NewsletterIssueContent, NewsletterRecipient, TeamNotification } from "@nw/email";

import type { GitHubApi } from "@nw/github";
import type { TokenContext } from "@nw/tasks";

import type { DevGitHub } from "./dev-github.js";
import type { GitHubOAuth } from "./github-auth.js";
import type { ChatPoster } from "./chat-notices.js";
import type { ContributorNoticeSender } from "./contributor-notices.js";

/** Plain config values. Built from env in src/deps.ts; tests pass their own. */
export interface ApiConfig {
  /** Browser origins allowed to call the public routes (/health, /public/*). */
  allowedOrigins: string[];
  /** The admin panel's origins: they call /auth/* and /admin/* with the session cookie. */
  adminOrigins: string[];
  /**
   * The website's origins: they call /auth/* and /contrib/* with the session cookie. Defaults to
   * the web origins in `allowedOrigins`.
   */
  contributorOrigins?: string[];
  /**
   * Other apps of ours a sign-in may send people back to (`returnTo`), e.g. the chat. The admin
   * panel's origins always may.
   */
  returnOrigins?: string[];
  /** OAuth client id of the admin panel's Google Identity Services button. */
  googleClientId: string;
  /** HS256 key for the `nw_session` cookie (one session for everyone, NB-ADR-0014). */
  sessionSecret: string;
  /**
   * Local development only: enables POST /auth/dev (sign in as an admin by email, no Google).
   * readEnv refuses to turn it on when running on Vercel.
   */
  devLogin?: boolean;
  /**
   * Novawerk Chat (apps/chat, NB-ADR-0014): GET /auth/chat hands a signed-in account to the chat
   * with a 60-second ticket signed with `secret` (CHAT_SSO_SECRET, the chat has the same one).
   * Unset: /auth/chat answers 404.
   */
  chatSso?: { url: string; secret: string };
  /** Ping apps/web to revalidate after portfolio edits (POST with `x-revalidate-secret`). */
  webRevalidate?: { url: string; secret: string };
  /** Vercel Cron's bearer token for /cron/*. Unset: those routes answer 404. */
  cronSecret?: string;
  /**
   * The website's server sends it as `x-nw-web-key` on its task board reads, which then skip the
   * anonymous per-network limit (Vercel's shared egress IPs would hit it). Unset: no exemption.
   */
  webReadKey?: string;
  /** The key for GET /stats/traffic, which only reads visit counts. Unset: it answers 404. */
  statsReadKey?: string;
  /** GitHub's webhook signing secret. Unset: POST /webhooks/github answers 404. */
  githubWebhookSecret?: string;
  /** Public origins of this API and of the website: the links in newsletter emails point there. */
  publicUrls: { apiUrl: string; webUrl: string };
}

/**
 * How approved outbox emails leave. Without `resendApiKey` a member can still approve; the email
 * then waits as `approved` until someone presses Send with a key in place.
 */
export interface OutboxSender {
  /** Verified sender, e.g. "Novawerk <info@novawerk.io>". */
  from: string;
  resendApiKey?: string;
}

/** Emails a 6-digit sign-in code. Wraps `sendSignInCode` from @nw/email (member or contributor wording). */
export type SignInCodeSender = (to: string, code: string) => Promise<unknown>;

/** Sends the welcome email (src/welcome.ts). Wraps `sendWelcome` from @nw/email. */
export type WelcomeSender = (to: string, name: string, send: { idempotencyKey: string }) => Promise<unknown>;

/** Emails the newsletter's confirmation link. Wraps `sendNewsletterConfirmation` from @nw/email. */
export type NewsletterConfirmationSender = (to: string, confirmUrl: string) => Promise<unknown>;

/**
 * Newsletter issues (src/newsletter-issues.ts). Wraps `sendNewsletterIssue` / `sendNewsletterTest`
 * from @nw/email. `sendBatch` takes at most 100 recipients and throws if none of them went out.
 */
export interface NewsletterIssueSender {
  sendBatch(
    issue: NewsletterIssueContent,
    recipients: NewsletterRecipient[],
    idempotencyKey: string,
  ): Promise<{ mode: "sent"; ids: string[] } | { mode: "logged" }>;
  /** Only to a novawerk.io address. */
  sendTest(issue: NewsletterIssueContent, to: string): Promise<unknown>;
}

/** Mail to the info@ group, relayed to Slack (POST /webhooks/resend). See src/inbound-mail.ts. */
export interface InboundMailOptions {
  /** The `whsec_…` signing secret of the Resend webhook. */
  webhookSecret: string;
  /** A full-access Resend key: reading a received email needs it. Separate from the sending key. */
  resendApiKey: string;
  /** Slack incoming webhook of the channel that shows the mail. */
  slackWebhookUrl: string;
  /** Only mail with this `List-ID` is posted, e.g. "info.novawerk.io". */
  listId: string;
  fetch?: typeof fetch;
}

/** Sends an internal notification to the team inbox. Wraps `notifyTeam` in production. */
export type Notifier = (message: TeamNotification) => Promise<unknown>;

export interface GoogleIdentity {
  email: string;
  sub: string;
  name?: string;
}

/** Verifies a Google Identity Services ID token. Throws if it is not valid for us. */
export type GoogleVerifier = (credential: string) => Promise<GoogleIdentity>;

export type Logger = Pick<Console, "error" | "warn">;

/** Which new row the intake agent should look at. */
export interface IntakeRef {
  table: "project_submissions" | "member_applications";
  id: string;
}

/** Starts the intake agent for one new row. In production: in the API, after the response (agents.ts). */
export type IntakeTrigger = (ref: IntakeRef) => Promise<unknown>;

/** What the promo agent should draft: one post, or the posts a project has reached. */
export type PromoRef = { postId: string } | { projectId: string };

/** Starts the promo agent. In production: in the API, after the response (agents.ts). */
export type PromoTrigger = (ref: PromoRef) => Promise<unknown>;

/** The Intake Agent chat (/public/intake/*). Built from env in src/deps.ts; tests pass a MockProvider. */
export interface IntakeChatOptions {
  provider: ModelProvider;
  /** Visitor messages per session. Default 40. */
  maxTurns?: number;
  /** New sessions per client IP per hour (in-memory, per instance). Default 20. */
  sessionsPerHour?: number;
  /** Model calls per visitor message. Default 6. */
  maxSteps?: number;
  /** How long a running turn holds the session lock before it expires on its own. Default 5 min. */
  turnLockMs?: number;
  hooks?: AgentHooks[];
}

/** Either a working chat, or the reason it is switched off (its routes then answer 503). */
export type IntakeChatDeps = IntakeChatOptions | { unavailable: string };

/** The admin assistant (/admin/chat). Same LLM settings as the Intake Agent, its own tools. */
export interface AdminChatOptions {
  provider: ModelProvider;
  /** Model calls per message. Default 8. */
  maxSteps?: number;
  /** Messages per chat. Default 200. */
  maxTurns?: number;
  /** How long a running turn holds the session lock before it expires on its own. Default 5 min. */
  turnLockMs?: number;
  hooks?: AgentHooks[];
}

/** Either a working assistant, or the reason it is switched off (its routes then answer 503). */
export type AdminChatDeps = AdminChatOptions | { unavailable: string };

export interface AppDeps {
  db: Database;
  env: ApiConfig;
  notify: Notifier;
  /** Defaults to verifying against Google's JWKS. Tests inject a fake. */
  verifyGoogleToken?: GoogleVerifier;
  /** Defaults to `console`. */
  logger?: Logger;
  /** Optional: without it the intake agent's safety cron picks new rows up later. */
  triggerIntake?: IntakeTrigger;
  /** Optional: without it new posts wait for the promo agent's daily run. */
  triggerPromo?: PromoTrigger;
  /** Drafts one post now and waits for it (the promo agent's code). Optional: without it the post chat can't rewrite. */
  draftPost?: (postId: string) => Promise<void>;
  /** Post pictures. Tests pass offline fonts and a fake fetch for the photo. */
  cards?: { fonts?: CardFontLoader; fetch?: typeof fetch };
  /** Optional: without it the Intake Agent chat routes answer 503. */
  intakeChat?: IntakeChatDeps;
  /** The engines the "Does AI know your shop?" check asks. Optional: without it /public/ai-check answers 503. */
  aiCheck?: AiCheckDeps;
  /** Optional: without it approving an outbox email never sends it. */
  outbox?: OutboxSender;
  /** Optional: without it /admin/chat answers 503. */
  adminChat?: AdminChatDeps;
  /** Vercel Blob. Optional: without a store's token, uploads to it answer 503. */
  files?: Files;
  /** Signing in by email. Optional: without it /auth/email/* answer 503 (GitHub and Google still work). */
  sendSignInCode?: SignInCodeSender;
  /** The welcome email, once per new account (NB-ADR-0014). Optional: without it none is sent. */
  sendWelcome?: WelcomeSender;
  /** Emails to contributors about their own tasks (src/contributor-notices.ts). Optional: without it the cron queues but sends nothing. */
  sendContributorNotice?: ContributorNoticeSender;
  /** Task board news for the team's chat room (src/chat-notices.ts, CHAT_BOT_URL). Optional: without it /cron/chat-notices does nothing. */
  postToChat?: ChatPoster;
  /** Double opt-in emails. Optional: without it POST /public/subscribe answers 503. */
  sendNewsletterConfirmation?: NewsletterConfirmationSender;
  /** Newsletter issues. Optional: without it sending an issue or a test answers 503. */
  newsletterIssues?: NewsletterIssueSender;
  /** Optional: without it POST /webhooks/resend answers 404. */
  inboundMail?: InboundMailOptions;
  /** Member sign-in with GitHub. Optional: without it /auth/contributor/github/* answer 503. */
  githubOAuth?: GitHubOAuth;
  /**
   * The GitHub App on our repository (comments, labels, the nightly reconcile). Optional: without
   * it the webhook still moves tasks but says nothing on the PR, and the reconcile is skipped.
   */
  githubApi?: GitHubApi;
  /** Local development without the App: GitHub simulated in the process (src/dev-github.ts, /dev/github). */
  devGitHub?: DevGitHub;
}

/** The signed-in member as the admin panel sees it. */
export interface AdminMember {
  id: string;
  displayName: string;
  email: string;
  /** `maintainer` sees the whole panel; a `member` only their projects (NB-ADR-0014). */
  role: Member["role"];
}

export const toAdminMember = (m: Member): AdminMember => ({
  id: m.id,
  displayName: m.displayName,
  email: m.email ?? "",
  role: m.role,
});

/** A member as /admin/members lists them. */
export const toMemberRow = (m: Member) => ({
  id: m.id,
  displayName: m.displayName,
  email: m.email ?? "",
  role: m.role,
  joinedOn: m.joinedOn,
  active: m.active,
  publicProfile: m.public,
  profileHandle: m.handle as string | null,
  profileBio: m.bio,
  createdAt: m.createdAt,
});

/** Hono env for every router in this app. */
export interface ApiEnv {
  /**
   * `member` on /admin, `contributor` on /contrib: the same account (src/auth.ts), seen by each.
   * `token` is set when it came with a personal access token (src/token-gate.ts), never on /admin.
   */
  Variables: { member: AdminMember; contributor: Member; token: TokenContext | undefined };
}
