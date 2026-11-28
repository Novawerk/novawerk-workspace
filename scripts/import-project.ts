#!/usr/bin/env tsx
// Add or update one portfolio project from a file in portfolio/, without the admin panel.
//
//   pnpm import:project portfolio/kiez-pantry.json                     check the file, write nothing
//   DATABASE_URL=… pnpm import:project portfolio/kiez-pantry.json --member haodong            …and say what would change
//   DATABASE_URL=… pnpm import:project portfolio/kiez-pantry.json --member haodong --apply
//
// The file is one JSON object in the shape POST /admin/projects takes (@nw/contracts
// projectInput): slug, title, tagline, description, body (Markdown), status, year, link,
// coverUrl, featured, sortOrder, launchDate. Leave status out for a draft. A slug already in
// the portfolio is updated with the fields the file has; a new one is created. It runs the
// admin panel's own code (apps/api/src/admin/projects.ts): the status timeline, the planned
// posts, and the website refresh when WEB_REVALIDATE_URL and WEB_REVALIDATE_SECRET are set.
// The member must be an active maintainer. Dry-run by default; a person runs --apply against
// the database they mean.

import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { eq } from "drizzle-orm";

import { projectInput } from "../packages/contracts/src/index.ts";
import { createDb, isMaintainer, members, projects } from "../packages/db/src/index.ts";
import { createProject, updateProject, type ProjectDeps } from "../apps/api/src/admin/projects.ts";

const USAGE = "Usage: pnpm import:project <portfolio/slug.json> [--member <maintainer id>] [--apply]";

const parse = () =>
  parseArgs({
    allowPositionals: true,
    options: { apply: { type: "boolean", default: false }, member: { type: "string" } },
  });

async function main(): Promise<number> {
  let args: ReturnType<typeof parse>;
  try {
    args = parse();
  } catch (err) {
    console.error(`${err instanceof Error ? err.message : err}\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = args;
  const file = positionals[0];
  if (!file) {
    console.error(USAGE);
    return 2;
  }

  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, "utf8"));
  } catch (err) {
    console.error(`Can't read ${file}: ${err instanceof Error ? err.message : err}`);
    return 1;
  }
  const parsed = projectInput.safeParse(raw);
  if (!parsed.success) {
    console.error(`${file} doesn't match the project format:`);
    for (const issue of parsed.error.issues) console.error(`  [${issue.path.join(".") || "file"}] ${issue.message}`);
    return 1;
  }
  const input = parsed.data;
  console.log(`${file}: ${input.title} (${input.slug}), status ${input.status ?? "draft"}`);

  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    if (values.apply) {
      console.error("\n--apply needs DATABASE_URL: set it to the database you mean to write to.");
      return 2;
    }
    console.log("\nDry run: the file is valid. Set DATABASE_URL to also check it against the portfolio.");
    return 0;
  }

  const db = createDb(url);
  try {
    if (values.member) {
      const [member] = await db
        .select({ role: members.role, active: members.active })
        .from(members)
        .where(eq(members.id, values.member))
        .limit(1);
      if (!member || !member.active || !isMaintainer(member)) {
        console.error(`\nNothing written: ${values.member} isn't an active maintainer.`);
        return 1;
      }
    }
    const [existing] = await db.select({ id: projects.id, status: projects.status }).from(projects).where(eq(projects.slug, input.slug)).limit(1);
    const plan = existing ? `update the project already there (now ${existing.status})` : "create it";
    if (!values.apply) {
      console.log(`\nDry run: this would ${plan}. Add --member <id> --apply to write.`);
      return 0;
    }
    if (!values.member) {
      console.error(`\n--apply needs --member <id>: the maintainer the change is recorded for.\n${USAGE}`);
      return 2;
    }

    const hookUrl = process.env.WEB_REVALIDATE_URL?.trim();
    const hookSecret = process.env.WEB_REVALIDATE_SECRET?.trim();
    const deps = {
      db,
      env: { webRevalidate: hookUrl && hookSecret ? { url: hookUrl, secret: hookSecret } : undefined },
      logger: console,
    } as unknown as ProjectDeps;

    const saved = existing ? await updateProject(deps, existing.id, input, values.member) : await createProject(deps, input, values.member);
    if (!saved) {
      console.error("\nThe project went away while saving. Run it again.");
      return 1;
    }
    console.log(`\n${existing ? "Updated" : "Created"} ${saved.project.title} (${saved.project.slug}), status ${saved.project.status}.`);
    console.log(`Website: ${saved.website}. Posts planned: ${saved.postsPlanned}.`);
    return 0;
  } finally {
    // The pool keeps the process alive until it closes (as in scripts/import-tasks.ts).
    await (db as unknown as { $client: { end(): Promise<void> } }).$client.end();
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err);
    process.exit(1);
  },
);
