# Content

> **Development version.** Names and behavior described here can still change.

## Virtual databases

Content lives in a tree of nodes that you build in the admin under **Virtual Databases**:

| Node | What it is |
|---|---|
| Directory | A folder. A top-level directory is a *virtual database* and gets its own menu in the admin. |
| List | A table of records, for example `ramen/shops`. |
| Scalar | A single record, for example the site settings in `site/settings`. |

A node's path is its slugs joined with `/`. Slugs use lowercase letters, numbers and `_`. A list can also be a *child list* of another list, for records that belong to a parent record.

The installer creates two virtual databases:

- `articles` with the list `articles/articles`, shown as **Posts**;
- `pages` with the list `pages/pages`, shown as **Pages**.

## Fields

Every record has a title, a slug, a status, a body (unless the list has no body) and categories. You add more fields per list or scalar:

| Input | Stored value |
|---|---|
| `text`, `textarea` | text |
| `number` | number |
| `date` | date |
| `select`, `radio` | one of the field's options (`value` and `label`) |
| `checkbox` | yes or no |
| `image` | the URL of an uploaded image |
| `html` | HTML, sanitized when saved |

Field settings:

- **Required:** the field must have a value.
- **Searchable:** a `select`, `radio` or `checkbox` field becomes a filter on search pages.
- **Show in list:** the field gets a column in the admin list.

## Records

- **Status.** A record is `draft`, `publish` or `trash`. Only published records are visible on the public site. A record in the trash can be restored or deleted for good.
- **Revisions.** Every save keeps a full copy, and you can restore an older one. You can also save changes to a published record as an unpublished draft revision; the public page stays the same until someone publishes the draft.
- **Preview.** You can preview a record before you publish it.
- **Body.** The body is HTML that passes an allow-list sanitizer when it is saved and again when it is shown. Scripts, event handlers and unknown tags are removed.
- **Slugs.** If two records get the same slug, the database rejects the second save and the editor shows a field error. Automatic slugs avoid collisions by adding `-2`, `-3` and so on.

## Categories

Each list can have a category tree. Posts (`articles/articles`) use categories to form public URLs.

## Public URLs

| URL | Page |
|---|---|
| `/` | The fixed page `home` from Pages, or the static file in `top_page`. |
| `/<category>` | The post whose slug equals the category's slug, if there is one. Otherwise, a list of the category's posts. |
| `/<category>/<slug>` | A post in that category or one of its children, a detail page, or a search page (see below). |
| `/<slug>` | A fixed page from Pages. |
| `/search?q=…` | Site search over posts, fixed pages and records shown on detail pages. |
| `/sitemap.xml`, `/robots.txt` | Generated from published content. robots.txt never mentions the admin path. |

## Detail and search pages without code

A post can present a whole list. First add two fields to the Posts list (`articles/articles`):

- `source`: a `text` field;
- `view`: a `select` field with the options `detail` and `search`.

### Detail pages

Write a post in a category, set `source` to a list path such as `ramen/shops`, and set `view` to `detail`. Its body becomes the template for every published record in that list. The record `ramen/shops` → `alpha` then appears at `/<category>/alpha`. The post itself has no page of its own.

### Search pages

Write another post in the same category, with `source` set to the list and `view` set to `search`. It appears at `/<category>/<its slug>`. Visitors can search by keyword (`q`) and by the list's searchable fields, and the parameters stay in the URL, for example `?q=miso&area=station&page=2`.

## Templates

Post and page bodies can contain placeholders:

| Placeholder | Output |
|---|---|
| `{{title}}` `{{slug}}` `{{published_at}}` `{{url}}` | Values of the record, escaped. |
| `{{fields.<key>}}` | A field value, escaped. Select and radio fields show the option label, and a checked checkbox shows `Yes`. |
| `{{body}}` | The record's body, as sanitized HTML. `html` fields behave the same way. |
| `{{#fields.image}}…{{/fields.image}}` | Shown only when the value is set. |
| `{{^fields.image}}…{{/fields.image}}` | Shown only when the value is empty. |
| `{{#items}}…{{/items}}` `{{^items}}…{{/items}}` | On search pages: the results, and the text to show when there are none. Inside the block, the names refer to each result. |
| `{{search_form}}` `{{pager}}` | The search form and the page links. In an ordinary post, `{{search_form}}` shows the search form of the category's search page. |

Unknown names become empty. The values you insert are not scanned for further placeholders, and the finished HTML is sanitized again.

On the `home` page you can also use:

- `{{settings.<key>}}` for any site setting;
- `{{#featured}}…{{/featured}}`, which repeats once for each child category of the setting `featured_category`, with `{{category}}`, `{{title}}`, `{{url}}` and `{{fields.<key>}}` inside.

## Site settings

The public layout reads its wording from the scalar `site/settings`. To use it, create a virtual database `site` with a scalar `settings` and add these text fields:

| Key | Use |
|---|---|
| `site_name` | Shown in the header. |
| `page_title` | The title suffix. |
| `description` | The default meta description. |
| `copyright` | The footer text. |
| `menu` | One menu item per line: `Label|/path` or `Label|https://…`. |
| `hero_image` | The default OGP image. |
| `featured_category` | The parent category of the cards on the top page. |

## Media

**Media** stores JPEG, PNG, GIF and WebP images:

- the type is checked by the file content, not the name;
- the limit is 5 MB per file (lower if PHP's upload limits are lower) and 8000 px per side;
- files get random names, and the original name is never used;
- for JPEG and PNG, metadata such as location data (EXIF, XMP, IPTC, comments and PNG text chunks) is removed.

Images are not resized, and GIF and WebP files keep their metadata.

Next: [Writing pages in TypeScript](pages.md).
