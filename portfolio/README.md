# portfolio/

Portfolio projects added from the repo instead of the admin panel, one JSON file per project
in the `projectInput` shape (`@nw/contracts`): `slug`, `title`, `tagline`, `description`,
`body` (Markdown), `status` (left out: a draft, off the website), `year`, `link`, `coverUrl`,
`featured`, `sortOrder`, `launchDate`.

Import one with the **Import project** workflow from the Actions tab: first with `apply` off
(a dry run that says whether it creates or updates), then with `apply` on. A slug already in the
portfolio is updated with the fields the file has. Locally: `pnpm import:project <file>`
(`scripts/import-project.ts`). The admin panel and the MCP tools (`create_project`) still work;
the latest save wins, so change a project in one place.

The text is public once the status leaves `draft`. Nothing private goes in these files.
