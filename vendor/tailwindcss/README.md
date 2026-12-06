# Tailwind CSS Play CDN 3.4.17

`tailwind.js` is the Play CDN build of Tailwind CSS 3.4.17 (https://cdn.tailwindcss.com/3.4.17), MIT License (see `LICENSE`).
sitepress serves it at `/assets/tailwind.js` instead of loading it from the CDN, so the site does not depend on a third-party script host
and can use a Content-Security-Policy without allowing it. Put a copy at `public_html/assets/tailwind.js` to let the web server serve it
directly; otherwise `index.php` answers that URL from this file.
