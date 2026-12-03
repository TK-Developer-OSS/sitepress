# Testing

## Unit and data-layer tests

```sh
cd public_html/sitepress
php tests/run.php
```

The suite runs TypeScript through NodePHP and checks the results:

- safe HTML, forms, sessions and templates;
- the data layer, against temporary SQLite databases. It covers admin, public and import contexts, slug collisions, concurrent saves, options and API keys.

The import tests run only when a site provides `seed/site.ts`.

## MCP test harness

```sh
php tests/mcp/harness.php            # HTTP checks
php tests/mcp/harness.php --claude   # also drive a real Claude Code client
```

The harness tests the AI endpoint end to end on an isolated copy of the site:

1. It copies the site into a work folder and installs a fresh database with a temporary user. The default folder is `<site>/work/mcp-harness`; choose another with `--dir`. The folder is rebuilt on every run and kept afterwards, so you can read the server log and the database.
2. It starts PHP's built-in web server on `127.0.0.1` with a router that mimics the `.htaccess` rewrites.
3. It builds test data through the MCP tools themselves: a list of fictional shops, fields, categories and a detail-page post.
4. It checks the API-key endpoint:
   - keys, rules and the tools;
   - drafts and draft revisions, sanitizing and validation;
   - uploads and origin checks;
   - public URLs.
5. It checks the one-time claude.ai connections:
   - OAuth metadata, authorize, approval, token, expiry and closing;
   - per-address MCP sessions;
   - that unknown addresses look like any missing page.
6. With `--claude`, it runs `claude -p` with a temporary MCP configuration. Your own Claude Code settings are not used or changed. Claude Code reads the structure and writes a record, and the harness checks the database.

The harness never touches your Apache setup, your real database, your uploads or your login-attempt records. `--db=PATH` runs the same checks on a copy of an existing database instead of a fresh one. That database needs a `ramen/shops` list.

Requirements:

- PHP with `curl` and `pdo_sqlite`;
- the `claude` command, for `--claude` only.
