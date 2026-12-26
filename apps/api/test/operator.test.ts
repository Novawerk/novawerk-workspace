// Claude as an operator (NB-ADR-0015): a maintainer connects it on the consent page, it works
// through the admin routes, nothing final happens without the person's yes, every change is
// logged, and ending the connection or the role stops it at the next call.

import { createHash, randomBytes } from "node:crypto";

import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { memberApplications, members, operatorActions, operatorConnections, outbox, projectSubmissions, projects, taskProposals, tasks, type Database } from "@nw/db";
import { createToken } from "@nw/tasks";

import { CATALOGUE, LEFT_OUT, describeAction } from "../src/operator/catalogue.js";
import { IDLE_DAYS, authenticateOperator, exchangeCode, refreshConnection, startConnection } from "../src/operator/connections.js";
import { REDIRECT_URIS } from "../src/operator/oauth.js";
import { ADMIN_ORIGIN, TEST_MEMBERS, TEST_SECRET, createTestDb, makeApp, resetDb, sessionCookie, type TestApp } from "./helpers.js";

const API = "https://api.novawerk.io";
const REDIRECT = REDIRECT_URIS[0]!;
const RESOURCE = `${API}/operator/mcp`;
const KEYS = { apiUrl: API, secret: TEST_SECRET };

let db: Database;
beforeAll(async () => {
  db = await createTestDb();
}, 60_000);
beforeEach(async () => {
  await resetDb(db);
  await db.insert(members).values([...TEST_MEMBERS, { id: "lena", handle: "lena", displayName: "Lena", email: "lena@example.org", githubId: 7 }]);
});

const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};
const form = (fields: Record<string, string>, headers: Record<string, string> = {}): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
  body: new URLSearchParams(fields).toString(),
});
const request = (challenge: string, extra: Record<string, string> = {}) => ({
  response_type: "code",
  client_id: "claude",
  redirect_uri: REDIRECT,
  code_challenge: challenge,
  code_challenge_method: "S256",
  state: "xyz",
  resource: RESOURCE,
  ...extra,
});

async function allow(app: TestApp, memberId = "ada") {
  const { verifier, challenge } = pkce();
  const res = await app.request(
    "/operator/authorize",
    form({ ...request(challenge), decision: "allow" }, { Cookie: await sessionCookie(memberId), Origin: API }),
  );
  return { res, verifier };
}
const token = (app: TestApp, fields: Record<string, string>) => app.request("/operator/token", form({ client_id: "claude", ...fields }));

/** Through the whole flow, as Claude does it. */
async function connect(app: TestApp, memberId = "ada") {
  const { res, verifier } = await allow(app, memberId);
  const code = new URL(res.headers.get("location")!).searchParams.get("code")!;
  const answer = await token(app, { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier, resource: RESOURCE });
  expect(answer.status).toBe(200);
  const body = (await answer.json()) as { access_token: string; refresh_token: string };
  return { access: body.access_token, refresh: body.refresh_token, code, verifier };
}

const rpc = (app: TestApp, bearer: string | undefined, method: string, params: unknown = {}, headers: Record<string, string> = {}) =>
  app.request("/operator/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-06-18",
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
async function tool(app: TestApp, bearer: string, name: string, args: unknown = {}) {
  const res = await rpc(app, bearer, "tools/call", { name, arguments: args });
  const { result } = (await res.json()) as any;
  const text = result.content[0].text as string;
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // plain text
  }
  return { isError: Boolean(result.isError), text, json };
}

describe("the catalogue", () => {
  it("knows every /admin route, or says why it is left out", () => {
    const routes = new Set(
      makeApp(db)
        .app.routes.filter((r) => r.method !== "ALL" && r.path.startsWith("/admin/"))
        .map((r) => `${r.method} ${r.path.slice("/admin".length)}`),
    );
    expect([...Object.keys(CATALOGUE), ...Object.keys(LEFT_OUT)].sort()).toEqual([...routes].sort());
  });

  it("reads with GET only, and calls every deletion and send final", () => {
    for (const [name, { level }] of Object.entries(CATALOGUE)) {
      expect(level === "read", name).toBe(name.startsWith("GET "));
      if (name.startsWith("DELETE ") || /\/send$|send-exact$/.test(name)) expect(level, name).toBe("final");
    }
  });

  it("describes each action, without the fields that stay in the browser", () => {
    for (const [name, action] of Object.entries(CATALOGUE)) expect(describeAction(name, action).what, name).toBeTruthy();
    const member = describeAction("POST /members", CATALOGUE["POST /members"]!) as any;
    expect(Object.keys(member.body.properties)).toContain("email");
    expect(Object.keys(member.body.properties)).not.toContain("role");
  });
});

describe("connecting", () => {
  it("tells Claude where to sign in", async () => {
    const { app } = makeApp(db);
    const res = await rpc(app, undefined, "tools/list");
    expect(res.status).toBe(401);
    const url = /resource_metadata="([^"]+)"/.exec(res.headers.get("www-authenticate")!)![1]!;
    const resource = (await (await app.request(new URL(url).pathname)).json()) as any;
    expect(resource).toMatchObject({ resource: RESOURCE, authorization_servers: [API] });
    const server = (await (await app.request("/.well-known/oauth-authorization-server")).json()) as any;
    expect(server).toMatchObject({ issuer: API, code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"] });
    for (const key of ["authorization_endpoint", "token_endpoint", "registration_endpoint"]) {
      const path = new URL(server[key]).pathname;
      expect((await app.request(path, { method: key === "authorization_endpoint" ? "GET" : "POST" })).status, path).toBe(400);
    }
  });

  it("registers Claude, and nobody else's callback", async () => {
    const { app } = makeApp(db);
    const register = (uris: string[]) =>
      app.request("/operator/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ redirect_uris: uris }) });
    const ok = await register([REDIRECT]);
    expect(ok.status).toBe(201);
    expect(await ok.json()).toMatchObject({ client_id: "claude", token_endpoint_auth_method: "none" });
    expect((await register(["https://evil.example/cb"])).status).toBe(400);
    expect((await register([REDIRECT, "https://evil.example/cb"])).status).toBe(400);
  });

  it("shows the consent page to maintainers only, never in a frame", async () => {
    const { app } = makeApp(db);
    const url = `/operator/authorize?${new URLSearchParams(request(pkce().challenge, { state: '"><script>' }))}`;
    expect((await app.request(url)).status).toBe(401);
    expect((await app.request(url, { headers: { Cookie: await sessionCookie("lena") } })).status).toBe(403);
    const page = await app.request(url, { headers: { Cookie: await sessionCookie("ada") } });
    expect(page.status).toBe(200);
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    const text = await page.text();
    expect(text).toContain("claude.ai");
    expect(text).not.toContain("<script>");
    expect(await db.select().from(operatorConnections)).toHaveLength(0);
  });

  it("never redirects anywhere but Claude", async () => {
    const { app } = makeApp(db);
    const Cookie = await sessionCookie("ada");
    for (const redirect_uri of ["https://evil.example/cb", `${REDIRECT}/../x`, "https://claude.ai.evil.example/api/mcp/auth_callback", "http://localhost:3118/callback"]) {
      const fields = request(pkce().challenge, { redirect_uri });
      expect((await app.request(`/operator/authorize?${new URLSearchParams(fields)}`, { headers: { Cookie } })).status, redirect_uri).toBe(400);
      const post = await app.request("/operator/authorize", form({ ...fields, decision: "allow" }, { Cookie, Origin: API }));
      expect(post.status, redirect_uri).toBe(400);
    }
    expect(await db.select().from(operatorConnections)).toHaveLength(0);
  });

  it("takes Allow only from our own page, from a maintainer", async () => {
    const { app } = makeApp(db);
    const fields = { ...request(pkce().challenge), decision: "allow" };
    const Cookie = await sessionCookie("ada");
    expect((await app.request("/operator/authorize", form(fields, { Cookie }))).status).toBe(403);
    expect((await app.request("/operator/authorize", form(fields, { Cookie, Origin: "https://novawerk.io" }))).status).toBe(403);
    expect((await app.request("/operator/authorize", form(fields, { Cookie, Origin: "null" }))).status).toBe(403);
    expect((await allow(app, "lena")).res.status).toBe(403);
    expect((await allow(app, "linus")).res.status).toBe(401);
    const cancelled = await app.request("/operator/authorize", form({ ...fields, decision: "cancel" }, { Cookie, Origin: API }));
    expect(new URL(cancelled.headers.get("location")!).searchParams.get("error")).toBe("access_denied");
    expect(await db.select().from(operatorConnections)).toHaveLength(0);
  });

  it("needs PKCE with S256 and our own resource", async () => {
    const { app } = makeApp(db);
    const Cookie = await sessionCookie("ada");
    const error = async (extra: Record<string, string>) => {
      const res = await app.request(`/operator/authorize?${new URLSearchParams(request(pkce().challenge, extra))}`, { headers: { Cookie } });
      return new URL(res.headers.get("location")!).searchParams.get("error");
    };
    expect(await error({ code_challenge_method: "plain" })).toBe("invalid_request");
    expect(await error({ code_challenge: "" })).toBe("invalid_request");
    expect(await error({ resource: `${API}/mcp` })).toBe("invalid_target");
  });

  it("gives tokens for a code once; a second use ends the connection", async () => {
    const { app, sent } = makeApp(db);
    const { res, verifier } = await allow(app);
    // The team hears of every new connection.
    expect(sent).toMatchObject([{ subject: expect.stringContaining("Ada") }]);
    const back = new URL(res.headers.get("location")!);
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
    expect(back.searchParams.get("state")).toBe("xyz");
    const fields = { grant_type: "authorization_code", code: back.searchParams.get("code")!, redirect_uri: REDIRECT, code_verifier: verifier };
    const first = (await (await token(app, fields)).json()) as any;
    expect((await rpc(app, first.access_token, "tools/list")).status).toBe(200);
    const second = await token(app, fields);
    expect(second.status).toBe(400);
    expect(await second.json()).toMatchObject({ error: "invalid_grant" });
    expect((await rpc(app, first.access_token, "tools/list")).status).toBe(401);
    // The database holds neither the code nor a token.
    const stored = JSON.stringify(await db.select().from(operatorConnections));
    for (const secret of [fields.code, first.access_token, first.refresh_token]) expect(stored).not.toContain(secret);
  });

  it("refuses a code with the wrong verifier, or too late", async () => {
    const { app } = makeApp(db);
    const { res } = await allow(app);
    const code = new URL(res.headers.get("location")!).searchParams.get("code")!;
    const wrong = await token(app, { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: pkce().verifier });
    expect(await wrong.json()).toMatchObject({ error: "invalid_grant" });

    const { verifier, challenge } = pkce();
    const late = await startConnection(db, "ada", { codeChallenge: challenge, redirectUri: REDIRECT });
    const input = { code: late, verifier, redirectUri: REDIRECT, ...KEYS };
    await expect(exchangeCode(db, input, new Date(Date.now() + 6 * 60_000))).rejects.toThrow(/isn't valid/);
  });

  it("refreshes in a chain, forgives a lost answer, and ends on a stolen token", async () => {
    const { app } = makeApp(db);
    const { refresh } = await connect(app);
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000);
    const go = (refreshToken: string, minutes: number) => refreshConnection(db, { refreshToken, ...KEYS }, at(minutes));
    const second = await go(refresh, 60);
    // The answer got lost and Claude asks again: the same next token, not a fork.
    expect((await go(refresh, 61)).refreshToken).toBe(second.refreshToken);
    const third = await go(second.refreshToken, 120);
    await expect(go(refresh, 121)).rejects.toThrow(/already used/);
    await expect(go(third.refreshToken, 122)).rejects.toThrow(/ended/);
  });

  it("two refreshes at once both get the live token", async () => {
    const { app } = makeApp(db);
    const { refresh } = await connect(app);
    const [a, b] = await Promise.all([0, 1].map(() => refreshConnection(db, { refreshToken: refresh, ...KEYS })));
    expect(a!.refreshToken).toBe(b!.refreshToken);
  });

  it("refuses a made-up refresh token without touching the connection, and an idle one", async () => {
    const { app } = makeApp(db);
    const { access, refresh } = await connect(app);
    const forged = refresh.replace(/\.0\./, ".1.");
    expect(await (await token(app, { grant_type: "refresh_token", refresh_token: forged })).json()).toMatchObject({ error: "invalid_grant" });
    expect((await rpc(app, access, "tools/list")).status).toBe(200);
    const later = new Date(Date.now() + (IDLE_DAYS + 1) * 24 * 3_600_000);
    await expect(refreshConnection(db, { refreshToken: refresh, ...KEYS }, later)).rejects.toThrow(/too long/);
  });

  it("access tokens last an hour", async () => {
    const { app } = makeApp(db);
    const { access } = await connect(app);
    expect(await authenticateOperator(db, access, KEYS)).toBeTruthy();
    expect(await authenticateOperator(db, access, KEYS, new Date(Date.now() + 61 * 60_000))).toBeNull();
    expect(await authenticateOperator(db, access, { ...KEYS, apiUrl: "https://other.example" })).toBeNull();
  });

  it("is a separate key: no other credential works here, and this one works nowhere else", async () => {
    const { app } = makeApp(db);
    await db.update(members).set({ githubId: 1 }).where(eq(members.id, "ada"));
    const pat = await createToken(db, "ada", { name: "x", scopes: ["projects:write"], expiresInDays: 30 });
    const cookie = await sessionCookie("ada");
    expect((await rpc(app, pat.secret, "tools/list")).status).toBe(401);
    expect((await rpc(app, cookie.split("=")[1], "tools/list")).status).toBe(401);
    expect((await rpc(app, undefined, "tools/list", {}, { Cookie: cookie })).status).toBe(401);

    const { access } = await connect(app);
    expect((await app.request("/admin/me", { headers: { Authorization: `Bearer ${access}` } })).status).toBe(401);
    expect((await app.request("/admin/me", { headers: { Cookie: `nw_session=${access}` } })).status).toBe(401);
    expect((await rpc(app, access, "tools/list", {}, { Origin: "https://evil.example" })).status).toBe(403);
  });

  it("ends for good when the maintainer is demoted, suspended or closed; anyone who runs Novawerk can cut it", async () => {
    const { app } = makeApp(db);
    const works = async (access: string) => (await rpc(app, access, "tools/list")).status === 200;
    for (const [off, on] of [
      [{ role: "member" }, { role: "maintainer" }],
      [{ suspendedAt: new Date() }, { suspendedAt: null }],
      [{ active: false }, { active: true }],
    ] as const) {
      const { access, refresh } = await connect(app);
      expect(await works(access)).toBe(true);
      await db.update(members).set(off).where(eq(members.id, "ada"));
      expect(await works(access), JSON.stringify(off)).toBe(false);
      await db.update(members).set(on).where(eq(members.id, "ada"));
      expect(await works(access)).toBe(false);
      expect((await token(app, { grant_type: "refresh_token", refresh_token: refresh })).status).toBe(400);
    }
    await db.delete(operatorConnections);
    const { access } = await connect(app);

    const [row] = await db.select().from(operatorConnections);
    const path = `/operator/connections/${row!.id}/revoke`;
    const Cookie = await sessionCookie("ada");
    expect((await app.request(path, form({}, { Cookie }))).status).toBe(403);
    const graces = { Cookie: await sessionCookie("grace"), Origin: API };
    expect((await app.request(path, form({}, graces))).status).toBe(403);
    expect(await works(access)).toBe(true);
    await db.update(members).set({ role: "maintainer" }).where(eq(members.id, "grace"));
    expect((await app.request(path, form({}, graces))).status).toBe(303);
    expect(await works(access)).toBe(false);
  });
});

describe("working", () => {
  const pitch = {
    name: "Mia Muster",
    email: "mia@example.com",
    projectName: "Kiez Pantry",
    product: "A shared pantry map",
    userJourney: "People open it",
    referencesAndInnovation: "Like a library",
    team: "Mia",
    timeline: "Spring",
    consentAt: new Date(),
  };

  it("shows what waits, and lists actions", async () => {
    const { app } = makeApp(db);
    const { access } = await connect(app);
    await db.insert(projectSubmissions).values(pitch);
    const { json } = await tool(app, access, "overview");
    expect(json).toMatchObject({ actingFor: "Ada", pitches: { count: 1, items: [{ projectName: "Kiez Pantry" }] }, emailsWaiting: { count: 0 }, tasksWithPlans: 0 });
    for (const key of ["applications", "suggestions", "reportedPosts", "postDrafts"]) expect(json[key], key).toMatchObject({ count: 0 });
    expect((await tool(app, access, "list_actions")).text).toContain("POST /proposals/:id/choose [act]");
    expect((await tool(app, access, "list_actions", { search: "outbox" })).json.map((a: any) => a.action)).toContain("POST /outbox/:id/send-exact");
  });

  it("runs every read action", async () => {
    const { app } = makeApp(db);
    const { access } = await connect(app);
    const id = "00000000-0000-4000-8000-000000000000";
    for (const [name, a] of Object.entries(CATALOGUE).filter(([, x]) => x.level === "read")) {
      const { text } = await tool(app, access, "read", { action: name, params: { id } });
      expect(text, name).not.toMatch(/Something went wrong|\(500\)|\(400\)/);
      expect(a.what).toBeTruthy();
    }
  });

  it("chooses a plan as the maintainer, and logs it", async () => {
    const { app } = makeApp(db);
    const { access } = await connect(app);
    const [task] = await db.insert(tasks).values({ title: "Dark mode", area: "web", size: "M", status: "open", criteria: ["Works"] }).returning();
    const [plan] = await db.insert(taskProposals).values({ taskId: task!.id, contributorId: "lena", approach: "A toggle", eta: "week", status: "pending" } as any).returning();
    const action = "POST /proposals/:id/choose";
    const done = await tool(app, access, "act", { action, params: { id: plan!.id }, body: {}, reason: "Haodong picked Lena's plan" });
    expect(done.text).not.toMatch(/Not done/);
    expect((await db.select().from(tasks))[0]).toMatchObject({ status: "assigned", assigneeId: "lena" });
    expect(await db.select().from(operatorActions)).toMatchObject([
      { action, path: `POST /proposals/${plan!.id}/choose`, memberId: "ada", status: 200, reason: "Haodong picked Lena's plan", approval: null },
    ]);
    const again = await tool(app, access, "act", { action, params: { id: plan!.id }, body: {}, reason: "Once more" });
    expect(again.isError).toBe(true);
    expect((await db.select().from(operatorActions))[1]!.status).toBeGreaterThanOrEqual(400);
  });

  it("sends our decline template at once, but not after an edit", async () => {
    const { app } = makeApp(db, { outbox: { from: "Novawerk <info@novawerk.io>" } });
    const { access } = await connect(app);
    const decline = async () => {
      const [row] = await db.insert(projectSubmissions).values(pitch).returning();
      await tool(app, access, "act", { action: "POST /submissions/:id/decline", params: { id: row!.id }, reason: "Not now" });
      return (await db.select().from(outbox).where(eq(outbox.relatedId, row!.id)))[0]!;
    };
    const template = (id: string) => tool(app, access, "act", { action: "POST /outbox/:id/send-template", params: { id }, reason: "Tell Mia" });
    const first = await decline();
    expect(first).toMatchObject({ to: "mia@example.com", status: "pending", template: "pitch_declined" });
    // No Resend key in tests: approved, not sent.
    expect((await template(first.id)).json).toMatchObject({ sent: false, email: { status: "approved", approvedBy: "ada" } });

    const second = await decline();
    await tool(app, access, "act", { action: "PATCH /outbox/:id", params: { id: second.id }, body: { body: "Something else" }, reason: "Reword" });
    expect((await template(second.id)).text).toMatch(/unedited/);
    expect((await db.select().from(outbox).where(eq(outbox.id, second.id)))[0]!.status).toBe("pending");
  });

  it("doesn't send a template the pitch outgrew, or one with a link for a name", async () => {
    const { app } = makeApp(db);
    const { access } = await connect(app);
    const declined = async (projectName: string) => {
      const [row] = await db.insert(projectSubmissions).values({ ...pitch, projectName }).returning();
      await tool(app, access, "act", { action: "POST /submissions/:id/decline", params: { id: row!.id }, reason: "Not now" });
      return (await db.select().from(outbox).where(eq(outbox.relatedId, row!.id)))[0]!;
    };
    const send = async (id: string) =>
      (await tool(app, access, "act", { action: "POST /outbox/:id/send-template", params: { id }, reason: "Tell them" })).text;
    expect(await send((await declined("Win at evil.example")).id)).toMatch(/looks like a link/);
    const mail = await declined("Kiez map");
    await db.update(projectSubmissions).set({ status: "accepted" }).where(eq(projectSubmissions.id, mail.relatedId!));
    expect(await send(mail.id)).toMatch(/decided differently/);
    expect((await db.select().from(outbox)).every((m) => m.status === "pending")).toBe(true);
  });

  it("ends with the change itself, even if Claude never called in between", async () => {
    const { app } = makeApp(db);
    await db.update(members).set({ role: "maintainer" }).where(eq(members.id, "grace"));
    const headers = { Cookie: await sessionCookie("grace"), Origin: ADMIN_ORIGIN, "Content-Type": "application/json" };
    const call = async ([method, path, body]: readonly [string, string, object]) =>
      expect((await app.request(path, { method, headers, body: JSON.stringify(body) })).status, path).toBeLessThan(300);
    for (const [off, on] of [
      [["PATCH", "/admin/members/ada", { role: "member" }], ["PATCH", "/admin/members/ada", { role: "maintainer" }]],
      [["PATCH", "/admin/members/ada", { active: false }], ["PATCH", "/admin/members/ada", { active: true }]],
      [["POST", "/admin/contributors/ada/suspend", { reason: "x" }], ["POST", "/admin/contributors/ada/unsuspend", { reason: "x" }]],
    ] as const) {
      const { access } = await connect(app);
      await call(off);
      await call(on);
      expect((await rpc(app, access, "tools/list")).status, off[1]).toBe(401);
    }
  });

  it("sends any other email only with a yes, and only as the maintainer saw it", async () => {
    const { app } = makeApp(db, { outbox: { from: "Novawerk <info@novawerk.io>" } });
    const { access } = await connect(app);
    const seen = { to: "mia@example.com", subject: "Hello", body: "Let's talk." };
    const queued = await tool(app, access, "act", { action: "POST /outbox", body: seen, reason: "Write to Mia" });
    const params = { id: queued.json.id };
    const send = { action: "POST /outbox/:id/send-exact", params, body: seen, reason: "Send it" };
    expect((await tool(app, access, "act", send)).text).toMatch(/act_final/);
    expect((await tool(app, access, "act_final", send)).isError).toBe(true);
    expect((await tool(app, access, "act_final", { ...send, approval: "  " })).isError).toBe(true);
    expect((await tool(app, access, "act_final", { ...send, body: {}, approval: "发吧" })).isError).toBe(true);
    expect((await tool(app, access, "act", { action: "POST /outbox/:id/send-template", params, reason: "Try it" })).isError).toBe(true);
    expect((await tool(app, access, "act_final", { ...send, action: "POST /outbox/:id/approve", approval: "发吧" })).isError).toBe(true);

    await tool(app, access, "act", { action: "PATCH /outbox/:id", params, body: { to: "eve@example.com" }, reason: "Swap it" });
    expect((await tool(app, access, "act_final", { ...send, approval: "发吧" })).text).toMatch(/reads differently/);
    expect((await db.select().from(outbox))[0]!.status).toBe("pending");
    const now = { ...send, body: { ...seen, to: "eve@example.com" }, approval: "发吧" };
    expect((await tool(app, access, "act_final", now)).json).toMatchObject({ sent: false, email: { status: "approved" } });
    expect((await db.select().from(operatorActions)).at(-1)).toMatchObject({ approval: "发吧", status: 200, fields: ["to", "subject", "body"] });
  });

  it("replaces a project's pictures only through act_final, and logs only field names it knows", async () => {
    const { app } = makeApp(db);
    const { access } = await connect(app);
    const made = await tool(app, access, "act", { action: "POST /projects", body: { slug: "kiez", title: "Kiez", description: "A map." }, reason: "Add it" });
    const [project] = await db.select().from(projects);
    expect(made.isError).toBe(false);
    const edit = { action: "PATCH /projects/:id", params: { id: project!.id }, reason: "Edit it" };
    expect((await tool(app, access, "act", { ...edit, body: { title: "Kiez map", "secret text": 1 } })).isError).toBe(false);
    expect((await db.select().from(operatorActions)).at(-1)!.fields).toEqual(["title"]);
    expect((await tool(app, access, "act", { ...edit, body: { coverUrl: null } })).text).toMatch(/act_final/);
    expect((await tool(app, access, "act_final", { ...edit, body: { coverUrl: null }, approval: "yes" })).isError).toBe(false);
  });

  it("never brings a closed maintainer back as one: not in Members, not through an application", async () => {
    const { app } = makeApp(db);
    const { access } = await connect(app);
    const [application] = await db
      .insert(memberApplications)
      .values({ name: "Linus", email: "linus@novawerk.io", background: "x", motivation: "y", availability: "Weekends", consentAt: new Date() })
      .returning();
    const reopen = { action: "PATCH /members/:id", params: { id: "linus" }, body: { active: true }, reason: "Reopen", approval: "yes" };
    expect((await tool(app, access, "act_final", reopen)).text).toMatch(/admin panel only/);
    const linus = async () => (await db.select().from(members).where(eq(members.id, "linus")))[0]!;
    expect(await linus()).toMatchObject({ active: false, role: "maintainer" });
    const accept = { action: "POST /applications/:id/accept", params: { id: application!.id }, body: {}, reason: "Accept", approval: "yes" };
    expect((await tool(app, access, "act_final", accept)).isError).toBe(false);
    expect(await linus()).toMatchObject({ active: true, role: "member" });
  });

  it("never makes anyone a maintainer", async () => {
    const { app } = makeApp(db);
    const { access } = await connect(app);
    const update = { action: "PATCH /members/:id", params: { id: "lena" }, reason: "Promote", approval: "yes" };
    expect((await tool(app, access, "act_final", { ...update, body: { role: "maintainer" } })).text).toMatch(/admin panel only/);
    const add = { id: "eve", displayName: "Eve", email: "eve@example.org", role: "maintainer" };
    expect((await tool(app, access, "act", { action: "POST /members", body: add, reason: "Add" })).isError).toBe(true);
    expect((await db.select().from(members).where(eq(members.id, "lena")))[0]!.role).toBe("member");
    expect(await db.select().from(members).where(eq(members.id, "eve"))).toHaveLength(0);
    expect(await db.select().from(operatorActions)).toHaveLength(0);
  });

  it("runs only what is in the catalogue, whatever the ids say", async () => {
    const { app } = makeApp(db);
    const { access } = await connect(app);
    const why = { reason: "Try it" };
    for (const action of ["DELETE /everything", "constructor", "GET /submissions/:id/resume", "POST /auth/dev"]) {
      expect((await tool(app, access, "act", { action, ...why })).isError, action).toBe(true);
    }
    expect((await tool(app, access, "read", { action: "GET /partners/:id" })).isError).toBe(true);
    expect((await tool(app, access, "read", { action: "GET /tasks/:id" })).text).toMatch(/every id/);
    expect((await tool(app, access, "read", { action: "GET /outbox/:id", params: { id: ".." } })).text).toMatch(/every id/);
    // A slash in an id stays part of the id.
    const sly = await tool(app, access, "act", { action: "POST /outbox/:id/reject", params: { id: "x/approve?" }, ...why });
    expect(sly.isError).toBe(true);
    expect((await db.select().from(operatorActions)).at(-1)).toMatchObject({ path: "POST /outbox/x%2Fapprove%3F/reject", status: 404 });
  });

  it("shows the log to its maintainer, escaped", async () => {
    const { app } = makeApp(db);
    const { access } = await connect(app);
    await tool(app, access, "act", { action: "POST /partners", body: { id: "acme", name: "Acme", stage: "intro" }, reason: "<b>New sponsor</b>" });
    const page = await app.request("/operator", { headers: { Cookie: await sessionCookie("ada") } });
    const text = await page.text();
    expect(text).toContain("POST /partners");
    expect(text).toContain("&lt;b&gt;New sponsor");
    expect((await app.request("/operator")).status).toBe(401);
    expect((await app.request("/operator", { headers: { Cookie: await sessionCookie("lena") } })).status).toBe(403);
  });
});

describe("info@", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const received = {
    id,
    from: "Mia <mia@example.com>",
    to: ["info@novawerk.io"],
    reply_to: ["mia@example.com"],
    subject: "Hello",
    text: "Can we talk?",
    message_id: "<abc@mail.example>",
    headers: { "list-id": "<info.novawerk.io>" },
  };
  const mail = (fetchImpl: typeof fetch) => ({
    inboundMail: { webhookSecret: "whsec_x", resendApiKey: "re_receiving", slackWebhookUrl: "https://slack.example", listId: "info.novawerk.io", fetch: fetchImpl },
  });

  it("reads mail and queues an answer in the same conversation", async () => {
    const calls = vi.fn(async (url: string | URL | Request) =>
      Response.json(String(url).includes(id) ? received : { has_more: false, data: [{ ...received, created_at: "2026-12-26T08:00:00Z" }] }),
    );
    const { app } = makeApp(db, mail(calls as unknown as typeof fetch));
    const { access } = await connect(app);
    const list = await tool(app, access, "read", { action: "GET /inbound", query: { limit: 5 } });
    expect(list.json).toMatchObject({ hasMore: false, emails: [{ id, subject: "Hello" }] });
    expect(String(calls.mock.calls[0]![0])).toBe("https://api.resend.com/emails/receiving?limit=5");
    const one = await tool(app, access, "read", { action: "GET /inbound/:id", params: { id } });
    expect(one.json).toMatchObject({ text: "Can we talk?", messageId: "<abc@mail.example>", viaInfoGroup: true });

    const body = { to: "mia@example.com", subject: "Re: Hello", body: "Yes.", inReplyTo: "<abc@mail.example>" };
    await tool(app, access, "act", { action: "POST /outbox", body, reason: "Answer Mia" });
    expect((await db.select().from(outbox))[0]).toMatchObject({ status: "pending", inReplyTo: "<abc@mail.example>" });
    const sly = await tool(app, access, "act", { action: "POST /outbox", body: { ...body, inReplyTo: "<a@b>\r\nBcc: x@y.z" }, reason: "x y z" });
    expect(sly.isError).toBe(true);
  });

  it("says when it isn't set up, or Resend fails", async () => {
    const off = makeApp(db).app;
    const { access } = await connect(off);
    expect((await tool(off, access, "read", { action: "GET /inbound" })).text).toMatch(/503/);
    const down = makeApp(db, mail((async () => new Response("no", { status: 500 })) as unknown as typeof fetch)).app;
    expect((await tool(down, access, "read", { action: "GET /inbound" })).text).toMatch(/502/);
  });
});
