# Writing pages in TypeScript

> **Development version.** The `sitepress` module API can still change.

Most pages come from the data (see [Content](content.md)). For anything else, write a page in TypeScript. NodePHP runs it inside PHP, so there is no build step: save the file and reload.

## Page files

A request for `/about` runs `pages/about.ts`. Paths can have up to 8 segments of letters, numbers, `-` and `_`. A path with no file under `pages/` goes to `routes/content.ts`, which serves posts, categories and fixed pages from the database. Admin screens follow the same pattern under `admin/pages/`.

A page exports `render()` and returns the whole document as safe HTML:

```ts
import { html, request } from 'sitepress'
import { db } from '../lib/db/index.ts'

export async function render() {
  const q = request.query.q ?? ''
  const shops = await db.records.find({ list: 'ramen/shops', search: q, limit: 10 })
  return html`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Shops</title></head>
<body>
  <form><input name="q" value="${q}"><button>Search</button></form>
  <ul>${shops.items.map(s => html`<li>${s.title}</li>`)}</ul>
</body>
</html>`
}
```

For the site's header and footer, use `layout()` from `lib/site/layout.ts`, as `routes/content.ts` does.

## Safe HTML

- `` html`…` `` escapes every value you insert. Values that are already safe HTML stay as they are, arrays are joined, and `null`, `undefined` and `false` become empty. Always quote attribute values: `` html`<a href="${url}">` ``.
- `HTML.sanitize(text)` turns user-written HTML into safe HTML with an allow-list. Use it for bodies and `html` fields.
- Safe HTML can only be made by these functions. A plain string is always escaped.

## The `sitepress` module

| Name | Use |
|---|---|
| `request` | `method`, `path`, `query`, `body` (form values) and `cookies`, all read-only. The session cookie is hidden. |
| `redirect(path, status?)` | Redirect within the site and stop. External URLs are refused. Use 303 after a POST. |
| `notFound()` | Answer 404 and stop. |
| `html`, `escapeHtml`, `HTML` | Safe HTML (above). `HTML.csrfField()` gives the hidden CSRF field for forms, and `HTML.csrfToken()` gives the token for `fetch`. |
| `session` | `get`, `set`, `delete`, `pull` (read once), `regenerate`, `destroy`. Values can be strings, numbers, booleans or `null`. |
| `site` | `url` (the configured `site_url`), `adminBase`, `isAdmin`, `isLoginPage`, `isDebug`, `isMcp`. |
| `auth` | `user()` and the login helpers used by the admin. |
| `uploads` | Image uploads, in the admin only. |

Editors and `tsc` can use the type definitions in `types/sitepress.d.ts`.

## Forms and CSRF

The entry point checks the CSRF token of every POST before your page runs, so a form only needs the hidden field:

```ts
html`<form method="post">${HTML.csrfField()} … </form>`
```

A POST from another origin is refused.

## The data layer

`lib/db/index.ts` exports `db`:

- `db.nodes`: virtual databases, lists and scalars;
- `db.fields`, `db.categories`, `db.records` (`find`, `get`, `save` and others), `db.revisions`;
- `db.scalar('site/settings')` to read a scalar.

Every save goes through the same checks as the admin: validation, sanitizing and revisions.

On public pages the data layer is read-only and returns published records only. Writing is allowed only for signed-in admin requests and for authorized AI requests.

`db.records.find` takes:

- `list`: a path or id;
- `search`;
- `category`, which includes child categories;
- `where`: a field or column, with `eq`, `ne`, `lt`, `le`, `gt`, `ge` or `like`;
- `order`, `limit` and `offset`.

## Streaming and partial updates

NodePHP's `nodephp:html` module adds two functions:

- `defer()` streams a slow part of the page after the rest has been sent;
- `region()` marks a part of the page that links and forms with `data-np-nav` can replace without a full reload.

See the [NodePHP documentation](https://github.com/TK-Developer-OSS/nodephp) for both.

Next: [AI access (MCP)](ai-access.md).
