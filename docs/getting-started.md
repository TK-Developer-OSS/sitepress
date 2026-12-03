# Getting started

> **Development version.** Do not use sitepress for a real site yet. Install it on a local or throwaway server.

## Folder layout

sitepress expects this layout. The repository is the `sitepress` folder inside the web root. Data stays outside the web root.

```
<site>/
├── data/                      created by the installer; keep it outside the web root
│   ├── sitepress.sqlite       the database
│   └── auth/                  login and API-key attempt records (for throttling)
└── public_html/               web root
    ├── .htaccess              rewrites every request to sitepress (you add this)
    ├── assets/uploads/        uploaded images (created on the first upload)
    └── sitepress/             this repository
```

The database location is set in `lib/db/config.ts` (`file:../../data/sitepress.sqlite`, relative to the `sitepress` folder). The upload and data folders can be changed in `config.php`.

## 1. Get the code

```sh
cd <site>/public_html
git clone --recurse-submodules -b dev https://github.com/TK-Developer-OSS/sitepress.git sitepress
```

`nodephp/` is a git submodule. If you cloned without `--recurse-submodules`, run `git submodule update --init` inside `sitepress`.

## 2. Route requests to sitepress

Put this in `<site>/public_html/.htaccess`:

```apache
DirectoryIndex index.php
RewriteEngine On
RewriteBase /

# Pass the Authorization header to PHP (the AI endpoint uses Bearer keys)
RewriteCond %{HTTP:Authorization} .
RewriteRule ^ - [E=HTTP_AUTHORIZATION:%{HTTP:Authorization}]

# Serve real files (images, CSS) as they are
RewriteCond %{REQUEST_FILENAME} -f [OR]
RewriteCond %{REQUEST_FILENAME} -d
RewriteRule ^ - [L]

# Everything else goes to sitepress
RewriteRule ^(.*)$ /sitepress/index.php [QSA,L]
```

The `.htaccess` files inside `sitepress/` already block direct access to its source, data and PHP files. `index.php` is the only entry point.

## 3. Install

```sh
cd <site>/public_html/sitepress
php bin/install.php --user=yourname
```

The installer runs from the command line only. It:

1. writes the table definitions and creates the database and its tables;
2. creates the built-in virtual databases `articles` (posts) and `pages` (fixed pages);
3. creates the first administrator, asking for the password twice without showing it. The password must be 8 to 72 bytes, not `admin` and not the user name;
4. changes `admin_path` in `config.php` to a random value such as `sp-1a2b3c4d5e6f7a8b`. It prints the new admin URL.

Options:

| Option | Meaning |
|---|---|
| `--password=PW` | Give the password on the command line instead of being asked. |
| `--keep-admin-path` | Keep the current `admin_path` instead of making a random one. |
| `--db-url=URL` | Use another database URL. |
| `--seed` | Also import site data from `seed/site.ts`. That file belongs to a site and is not part of this repository. |

If a user already exists, the installer does nothing. To start over, delete the database file.

The web server needs write access to `<site>/data`, and to `<site>/public_html/assets/uploads` if you upload images.

## 4. Configure

Edit `config.php`:

| Key | Meaning |
|---|---|
| `site_url` | The public address of the site, with no trailing slash, for example `https://example.com`. It is used for canonical URLs, OGP tags, the sitemap and the AI endpoint. It is never taken from the request's Host header. |
| `admin_path` | The first part of the admin URL. Keep it unguessable; robots.txt does not mention it. |
| `top_page` | `null` to use the CMS page `home` as the top page, or a path to a static HTML file. |
| `uploads_dir`, `uploads_url` | Where uploaded images go. The default is `public_html/assets/uploads`, served at `/assets/uploads`. |
| `data_dir` | Where the attempt records for throttling go. The default is `<site>/data`. |

Set the environment variable `SITEPRESS_DEBUG=1` only on a development machine. It shows error details and test pages.

## 5. Sign in

Open `https://<your site>/<admin_path>/` and sign in. From the dashboard you can:

- create virtual databases, lists and fields under **Virtual Databases**;
- write posts under **Posts** and fixed pages under **Pages**;
- upload images under **Media**;
- let AI tools in under **AI Access**.

Next: [Content](content.md).
