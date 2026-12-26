// The operator's keys (NB-ADR-0015). A maintainer presses Allow once; that makes one row in
// operator_connections, which every later request is checked against, so revoking it (or losing
// the maintainer role) stops Claude at the next call.
//
//   code      random, 5 minutes, works once, stored hashed. Used twice: the connection is revoked.
//   access    a signed JWT for this MCP server only, 1 hour
//   refresh   `nwr_<connection>.<n>.<signature>`. Each use moves the chain to n+1. The one before
//             still works for 10 minutes and gets the same answer (a lost response, or two
//             refreshes at once); an older one means a copy is around, and revokes the connection.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { and, desc, eq, isNotNull, isNull, lt, or } from "drizzle-orm";
import { SignJWT, jwtVerify } from "jose";

import { isMaintainer, members, operatorConnections, type Database, type Member, type OperatorConnection } from "@nw/db";

export const OPERATOR_SCOPE = "operator";
export const ACCESS_TTL_SECONDS = 60 * 60;
const CODE_TTL_MS = 5 * 60_000;
const REFRESH_GRACE_MS = 10 * 60_000;
/** A connection nobody used for this long asks for Allow again. */
export const IDLE_DAYS = 90;
const TOUCH_MS = 60_000;

const ISSUER = "nw-operator";
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const keyFrom = (secret: string) => new TextEncoder().encode(secret);
const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** The MCP server's address: what a token is for, and what the person enters in Claude. */
export const operatorResource = (apiUrl: string) => `${apiUrl}/operator/mcp`;

/** Only maintainers with an open, unsuspended account. */
export const mayOperate = (member: Member) => member.active && !member.suspendedAt && isMaintainer(member);

/** OAuth's `invalid_grant`: start again from Allow. */
export class GrantError extends Error {}

export interface OperatorTokens {
  accessToken: string;
  refreshToken: string;
}

export async function startConnection(
  db: Database,
  memberId: string,
  input: { codeChallenge: string; redirectUri: string },
  now = new Date(),
): Promise<string> {
  const code = randomBytes(32).toString("base64url");
  await db.insert(operatorConnections).values({
    memberId,
    codeHash: sha256(code),
    codeExpiresAt: new Date(now.getTime() + CODE_TTL_MS),
    codeChallenge: input.codeChallenge,
    redirectUri: input.redirectUri,
    createdAt: now,
  });
  return code;
}

const refreshSignature = (secret: string, id: string, seq: number) =>
  createHmac("sha256", secret).update(`nw-operator-refresh:${id}:${seq}`).digest("base64url");

async function tokensFor(connection: OperatorConnection, seq: number, apiUrl: string, secret: string, now: Date): Promise<OperatorTokens> {
  const seconds = Math.floor(now.getTime() / 1000);
  const accessToken = await new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(connection.id)
    .setIssuer(ISSUER)
    .setAudience(operatorResource(apiUrl))
    .setIssuedAt(seconds)
    .setExpirationTime(seconds + ACCESS_TTL_SECONDS)
    .sign(keyFrom(secret));
  return { accessToken, refreshToken: `nwr_${connection.id}.${seq}.${refreshSignature(secret, connection.id, seq)}` };
}

async function load(db: Database, id: string) {
  const [row] = await db
    .select({ connection: operatorConnections, member: members })
    .from(operatorConnections)
    .innerJoin(members, eq(members.id, operatorConnections.memberId))
    .where(eq(operatorConnections.id, id))
    .limit(1);
  return row;
}

const revoke = (db: Database, id: string, now: Date) =>
  db
    .update(operatorConnections)
    .set({ revokedAt: now })
    .where(and(eq(operatorConnections.id, id), isNull(operatorConnections.revokedAt)));

export async function exchangeCode(
  db: Database,
  input: { code: string; verifier: string; redirectUri: string; apiUrl: string; secret: string },
  now = new Date(),
): Promise<OperatorTokens> {
  const codeHash = sha256(input.code);
  // Claim it first: two requests with the same code can't both get tokens.
  const [claimed] = await db
    .update(operatorConnections)
    .set({ codeUsedAt: now, refreshedAt: now })
    .where(and(eq(operatorConnections.codeHash, codeHash), isNull(operatorConnections.codeUsedAt)))
    .returning();
  if (!claimed) {
    const [used] = await db.select({ id: operatorConnections.id }).from(operatorConnections).where(eq(operatorConnections.codeHash, codeHash));
    if (used) await revoke(db, used.id, now);
    throw new GrantError("That code isn't valid or was already used");
  }
  const challenge = createHash("sha256").update(input.verifier).digest("base64url");
  const row = await load(db, claimed.id);
  if (
    claimed.revokedAt ||
    claimed.codeExpiresAt <= now ||
    claimed.redirectUri !== input.redirectUri ||
    !same(challenge, claimed.codeChallenge) ||
    !row ||
    !mayOperate(row.member)
  ) {
    await revoke(db, claimed.id, now);
    throw new GrantError("That code isn't valid");
  }
  return tokensFor(claimed, 0, input.apiUrl, input.secret, now);
}

const REFRESH = /^nwr_([0-9a-f-]{36})\.(\d{1,9})\.([A-Za-z0-9_-]{43})$/;

export async function refreshConnection(
  db: Database,
  input: { refreshToken: string; apiUrl: string; secret: string },
  now = new Date(),
): Promise<OperatorTokens> {
  const [, id, n, signature] = REFRESH.exec(input.refreshToken) ?? [];
  const seq = Number(n);
  if (!id || !signature || !same(signature, refreshSignature(input.secret, id, seq))) throw new GrantError("Not a refresh token");

  const idleSince = new Date(now.getTime() - IDLE_DAYS * 24 * 3_600_000);
  const before = await load(db, id);
  if (before && !mayOperate(before.member)) await revoke(db, id, now);
  if (!before || before.connection.revokedAt || !before.connection.refreshedAt || !mayOperate(before.member)) {
    throw new GrantError("This connection was ended");
  }
  if (before.connection.refreshedAt < idleSince) throw new GrantError("This connection wasn't used for too long");

  const [moved] = await db
    .update(operatorConnections)
    .set({ refreshSeq: seq + 1, refreshedAt: now })
    .where(and(eq(operatorConnections.id, id), eq(operatorConnections.refreshSeq, seq), isNull(operatorConnections.revokedAt)))
    .returning();
  if (moved) return tokensFor(moved, seq + 1, input.apiUrl, input.secret, now);

  const current = (await load(db, id))?.connection;
  if (
    current &&
    !current.revokedAt &&
    current.refreshSeq === seq + 1 &&
    current.refreshedAt!.getTime() > now.getTime() - REFRESH_GRACE_MS
  ) {
    return tokensFor(current, current.refreshSeq, input.apiUrl, input.secret, now);
  }
  await revoke(db, id, now);
  throw new GrantError("This refresh token was already used");
}

/** The connection and maintainer behind an access token, or null. Read fresh on every call. */
export async function authenticateOperator(
  db: Database,
  accessToken: string,
  { apiUrl, secret }: { apiUrl: string; secret: string },
  now = new Date(),
): Promise<{ connection: OperatorConnection; member: Member } | null> {
  let id: string | undefined;
  try {
    const { payload } = await jwtVerify(accessToken, keyFrom(secret), {
      issuer: ISSUER,
      audience: operatorResource(apiUrl),
      algorithms: ["HS256"],
      currentDate: now,
    });
    id = payload.sub;
  } catch {
    return null;
  }
  const row = id ? await load(db, id) : undefined;
  if (!row || row.connection.revokedAt) return null;
  // Demoted, suspended or closed: it ends for good, and doesn't wake up if the role comes back.
  if (!mayOperate(row.member)) {
    await revoke(db, row.connection.id, now);
    return null;
  }
  await db
    .update(operatorConnections)
    .set({ lastUsedAt: now })
    .where(
      and(
        eq(operatorConnections.id, row.connection.id),
        or(isNull(operatorConnections.lastUsedAt), lt(operatorConnections.lastUsedAt, new Date(now.getTime() - TOUCH_MS))),
      ),
    );
  return row;
}

/** Every live connection, newest first, with whose it is. Maintainers see each other's. */
export async function listConnections(db: Database) {
  return db
    .select({ connection: operatorConnections, name: members.displayName })
    .from(operatorConnections)
    .innerJoin(members, eq(members.id, operatorConnections.memberId))
    .where(and(isNull(operatorConnections.revokedAt), isNotNull(operatorConnections.codeUsedAt)))
    .orderBy(desc(operatorConnections.createdAt));
}

/** End a connection. Any maintainer may end any of them. */
export async function endConnection(db: Database, id: string, now = new Date()): Promise<void> {
  await revoke(db, id, now);
}
