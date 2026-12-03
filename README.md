# sitepress

> **Development version.** sitepress is under active development. Its database layout, APIs and screens still change without notice, and there is no upgrade path between versions yet. **Do not use it to build or run a real site.** Try it on a local or throwaway server only.

sitepress is a small content management system written in TypeScript that runs on ordinary PHP hosting. Pages, the admin screens and the data layer are TypeScript. [NodePHP](https://github.com/TK-Developer-OSS/nodephp) runs that TypeScript inside PHP, so you can deploy it with no Node.js process, no build step, and nothing more than Apache and PHP. The aim is for the same TypeScript to run on Node.js too.

## Features

- **Virtual databases.** Model your content as directories, lists and scalars (single-record settings) with custom fields: text, textarea, number, date, select, radio, checkbox, image and HTML. Fields are defined in the admin, not in code.
- **Admin screens.** Lists with search and filters, an editor, categories, revisions with restore, preview, a media library, and a profile page. The layout and wording follow WordPress conventions.
- **Public pages from the data.** Articles live under category URLs (`/<category>/<slug>`). An article can act as a template for a whole list, which gives you detail pages (`/ramen/<shop>`) and search pages with filters, with no code. The pieces are a site search, a sitemap, canonical URLs and OGP tags.
- **Security defaults.** Every HTML value is escaped, rich text goes through an allow-list sanitizer, all POSTs are CSRF-checked, uploads are type-checked by content (JPEG and PNG are also stripped of metadata such as location), and failed logins are throttled. The admin lives at an unguessable path.
- **AI access (MCP).** AI tools such as Claude Code can read and edit the site through a [Model Context Protocol](https://modelcontextprotocol.io) endpoint. Requests use API keys, and the admin sets rules for what an AI may do (publish, trash, change structure, upload). claude.ai connectors can sign in with OAuth, but only through a one-time address that you open from the admin for one hour. There is no permanently open sign-in endpoint.
- **Installer and tests.** A command-line installer and a test suite. A test harness runs a real Claude Code client against an isolated copy of the site.

## Requirements

- PHP 8.1 or later, with `pdo_sqlite` (SQLite is the only database tested so far)
- Apache with `mod_rewrite` and `.htaccess` enabled (`AllowOverride All`)
- Git, to fetch NodePHP as a submodule

## Quick start

```sh
# <site>/public_html is the web root
cd <site>/public_html
git clone --recurse-submodules -b dev https://github.com/TK-Developer-OSS/sitepress.git sitepress
cd sitepress
php bin/install.php --user=yourname
```

Then add the rewrite rules to `<site>/public_html/.htaccess`, set `site_url` in `config.php`, and open the admin at the path the installer prints. [Getting started](docs/getting-started.md) walks through each step.

## Documentation

- [Getting started](docs/getting-started.md): installation, configuration, folder layout and first login.
- [Content](docs/content.md): virtual databases, fields, records, categories, public URLs, templates, detail and search pages, and site settings.
- [Writing pages in TypeScript](docs/pages.md): page files and the `sitepress` module API.
- [AI access (MCP)](docs/ai-access.md): API keys, rules, Claude Code, Claude on GitHub, and one-time claude.ai connections.
- [Testing](docs/testing.md): the test suite and the MCP test harness.

## Status and known limits

- Development version: see the note at the top.
- The time zone is fixed to Asia/Tokyo.
- Uploaded images are stored as sent and are not resized.
- Code comments are mostly in Japanese.

## License

[MIT](LICENSE)
