// ログインの画面(#20)。照合・セッション ID の作り直し・試行回数の制限は PHP のセル(auth.login)。ここはユーザーを引いて渡すだけ
import { html, request, redirect, site, auth, HTML } from 'sitepress'
import { db } from '../../lib/db/index.ts'

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** ログインの後に戻る先。管理画面の中のパスだけ(ほかは管理画面のトップ) */
function nextUrl(v: unknown): string {
  const s = str(v)
  const base = site.adminBase
  return (s === base || s.startsWith(base + '/') || s.startsWith(base + '?')) && /^\/[\x21-\x7E]{0,500}$/.test(s) && !s.startsWith(base + '/login') ? s : base
}

export async function render() {
  const next = nextUrl(request.query.next)
  if (auth.user()) redirect(next)
  const created = await db.users.ensureDefault()
  let error = ''
  let login = ''
  if (request.method === 'POST') {
    login = str(request.body.log).trim().slice(0, 64)
    // 保存できるパスワードは 72 バイトまで。長すぎる値は空として照合する(失敗の 1 回に数える。auth は 1024 バイトを超えると TypeError)
    const pwd = str(request.body.pwd)
    const r = auth.login(login, pwd.length > 256 ? '' : pwd, await db.users.forLogin(login))
    if (r === 0) redirect(next, 303)
    error = r < 0 ? 'The user name or password is incorrect.' : `Too many failed attempts. Try again in ${Math.ceil(r / 60)} minute${r > 60 ? 's' : ''}.`
  }
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Log In ‹ sitepress Admin</title>
<link rel="stylesheet" href="${site.adminBase}/_assets/admin.css" id="css-modern">
<link rel="stylesheet" href="${site.adminBase}/_assets/classic.css" id="css-classic" disabled>
<script src="${site.adminBase}/_assets/theme.js"></script>
</head>
<body class="login-page">
<main id="login">
  <h1 class="brand">sitepress</h1>
  ${created ? html`<div class="notice notice-info" role="status"><p>Created the first user. Log in with <code>admin</code> / <code>admin</code>, then change the password.</p></div>` : ''}
  ${request.query.loggedout === '1' && !error ? html`<div class="notice notice-info" role="status"><p>You are now logged out.</p></div>` : ''}
  ${error ? html`<div class="notice notice-error" role="alert"><p>${error}</p></div>` : ''}
  <form method="post" action="${site.adminBase}/login${next !== site.adminBase ? `?next=${encodeURIComponent(next)}` : ''}" class="login-box">
    ${HTML.csrfField()}
    <p><label for="user_login">User name</label><input type="text" name="log" id="user_login" value="${login}" autocomplete="username" autocapitalize="off" spellcheck="false" maxlength="64" required autofocus></p>
    <p><label for="user_pass">Password</label><input type="password" name="pwd" id="user_pass" autocomplete="current-password" maxlength="1024" required></p>
    <p class="submit"><button type="submit" class="button button-primary">Log In</button></p>
  </form>
  <p class="back"><a href="/">← Go to the site</a></p>
</main>
</body>
</html>`
}
