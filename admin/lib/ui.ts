/**
 * 管理画面の共通部品: レイアウト(WordPress と同じ配置)、通知、URL、ページ送り。
 */
import { html, session, site, auth, HTML, type SafeHtml } from 'sitepress'
import { db } from '../../lib/db/index.ts'
import { cva, type VariantProps } from '../../lib/cva.ts'

/** ボタンの見た目。class="${button({ intent: 'primary' })}" のように使う。 */
export const button = cva('button', {
  variants: {
    intent: { primary: 'button-primary', secondary: 'button-secondary', link: 'button-link' },
    tone: { default: '', danger: 'is-danger' },
    size: { sm: 'button-small', md: '' },
    disabled: { true: 'is-disabled', false: '' },
  },
  defaultVariants: { intent: 'secondary', tone: 'default', size: 'md' },
})
export type ButtonProps = VariantProps<typeof button>

/** 通知の帯。 */
export const notice = cva('notice', {
  variants: { kind: { success: 'notice-success', error: 'notice-error', warning: 'notice-warning', info: 'notice-info' } },
  defaultVariants: { kind: 'success' },
})

/** 管理画面の URL。site.adminBase(設定で変わる)を必ず通す。 */
export function adminUrl(page: string, query: Record<string, string | number | undefined> = {}): string {
  const q = Object.entries(query)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&')
  return `${site.adminBase}${page === '' ? '/' : '/' + page}${q ? '?' + q : ''}`
}

/** 次の画面で一度だけ出す通知。 */
export function flash(message: string, kind: 'success' | 'error' = 'success'): void {
  session.set('admin.notice', message)
  session.set('admin.noticeKind', kind)
}

function noticeHtml(): SafeHtml {
  const m = session.pull('admin.notice')
  const k = session.pull('admin.noticeKind')
  if (typeof m !== 'string') return html``
  return html`<div class="${notice({ kind: k === 'error' ? 'error' : 'success' })}" role="status"><p>${m}</p></div>`
}

export interface LayoutOptions {
  title: string
  /** メニューで強調する項目: 'dashboard' / 'vdbs' / 'profile' / 'node'(node で指すディレクトリ・リスト・スカラ) */
  current: string
  /** 開いているノード(ディレクトリ・リスト・スカラ)の id。メニューでその仮想データベースを開く */
  node?: number
  body: SafeHtml
  /** 見出しの横のボタン(「新規追加」など) */
  action?: { label: string; href: string }
  /** 全幅にする(編集画面など) */
  wide?: boolean
}

export async function layout(o: LayoutOptions): Promise<SafeHtml> {
  const vdbs = (await db.nodes.vdbs()).filter(v => !v.hidden)
  const chain = o.node ? await db.nodes.ancestors(o.node) : []
  const openVdb = chain.length ? chain[0].id : 0
  const item = (key: string, label: string, href: string) =>
    html`<li class="${o.current === key ? 'current' : ''}"><a href="${href}">${label}</a></li>`
  const vdbMenus = await Promise.all(vdbs.map(async v => {
    const open = v.id === openVdb
    let sub: SafeHtml | '' = ''
    if (open) {
      const kids = (await db.nodes.children(v.id)).filter(n => n.kind !== 'dir')
      sub = html`<ul class="submenu">
          <li class="${o.node === v.id ? 'current' : ''}"><a href="${adminUrl('dir', { id: v.id })}">Contents</a></li>
          ${kids.map(n => html`<li class="${chain.some(x => x.id === n.id) ? 'current' : ''}"><a href="${nodeUrl(n)}">${n.title}</a></li>`)}
        </ul>`
    }
    return html`<li class="${open ? 'current' : ''}"><a href="${adminUrl('dir', { id: v.id })}">${v.title}</a>${sub}</li>`
  }))
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${o.title} ‹ sitepress Admin</title>
<link rel="stylesheet" href="${site.adminBase}/_assets/admin.css" id="css-modern">
<link rel="stylesheet" href="${site.adminBase}/_assets/classic.css" id="css-classic" disabled>
<script src="${site.adminBase}/_assets/theme.js"></script>
</head>
<body>
<div id="adminbar"><a href="${adminUrl('')}" class="brand">sitepress</a><a href="/" target="_blank" rel="noopener">View site</a><span class="spacer"></span><label class="theme-switch"><span class="screen-reader-text">Theme</span><select data-theme-select hidden title="Theme"><option value="auto">Theme: Auto</option><option value="light">Theme: Light</option><option value="dark">Theme: Dark</option><option value="classic">Theme: Classic</option></select></label>${site.isDebug ? html`<span class="dev">Development</span>` : ''}${userBox()}</div>
<div id="wrap">
<nav id="adminmenu" aria-label="Admin menu"><ul>
${item('dashboard', 'Dashboard', adminUrl(''))}
${vdbMenus}
<li class="sep"></li>
${item('media', 'Media', adminUrl('media'))}
${item('ai-access', 'AI Access', adminUrl('ai-access'))}
${item('vdbs', 'Virtual Databases', adminUrl('vdbs'))}
${item('profile', 'Profile', adminUrl('profile'))}
</ul></nav>
<main id="content" class="${o.wide ? 'wide' : ''}">
<h1 class="page-title">${o.title}${o.action ? html` <a class="${button({ size: 'sm' })}" href="${o.action.href}">${o.action.label}</a>` : ''}</h1>
${noticeHtml()}
${o.body}
</main>
</div>
<script src="${site.adminBase}/_assets/admin.js"></script>
</body>
</html>`
}

/** 上の帯のユーザー名とログアウト(ログアウトは CSRF トークン付きの POST) */
function userBox(): SafeHtml {
  const u = auth.user()
  if (!u) return html``
  return html`<span class="user"><a href="${adminUrl('profile')}">${u.name || u.login}</a><form method="post" action="${adminUrl('logout')}" class="inline">${HTML.csrfField()}<button type="submit" class="logout">Log Out</button></form></span>`
}

/** ノードを開く URL(ディレクトリは中身、リストは一覧、スカラは 1 件の編集) */
export function nodeUrl(n: { id: number; kind: string }): string {
  return n.kind === 'dir' ? adminUrl('dir', { id: n.id }) : n.kind === 'list' ? adminUrl('records', { list: n.id }) : adminUrl('edit', { list: n.id })
}

export const KIND_LABEL: Record<string, string> = { dir: 'Directory', list: 'List', scalar: 'Scalar' }

/** パンくず(仮想データベースから、そのノードまで) */
export async function breadcrumb(id: number, tail: string = ''): Promise<SafeHtml> {
  const chain = await db.nodes.ancestors(id)
  return html`<nav class="breadcrumb" aria-label="Breadcrumb">${chain.map((n, i) => html`${i ? ' › ' : ''}<a href="${nodeUrl(n)}">${n.title}</a>`)}${tail ? html` › <span>${tail}</span>` : ''}</nav>`
}

export function errorsList(errors: Record<string, string>): SafeHtml {
  const entries = Object.entries(errors)
  if (entries.length === 0) return html``
  return html`<div class="${notice({ kind: 'error' })}" role="alert"><p>Could not save.</p><ul>${entries.map(([, m]) => html`<li>${m}</li>`)}</ul></div>`
}

export function fieldError(errors: Record<string, string>, key: string): SafeHtml {
  return errors[key] ? html`<p class="field-error">${errors[key]}</p>` : html``
}

/** ページ送り(WordPress と同じ「全 n 件 « ‹ 1 / 5 › »」) */
export function pagination(total: number, page: number, perPage: number, urlFor: (p: number) => string): SafeHtml {
  const pages = Math.max(1, Math.ceil(total / perPage))
  const link = (p: number, label: string, title: string) =>
    p < 1 || p > pages || p === page ? html`<span class="${button({ disabled: true })}" aria-hidden="true">${label}</span>` : html`<a class="${button()}" href="${urlFor(p)}" title="${title}">${label}</a>`
  return html`<div class="tablenav-pages"><span class="displaying-num">${total} ${total === 1 ? 'item' : 'items'}</span>${pages > 1 ? html`${link(1, '«', 'First page')}${link(page - 1, '‹', 'Previous page')}<span class="paging-input">${page} / ${pages}</span>${link(page + 1, '›', 'Next page')}${link(pages, '»', 'Last page')}` : ''}</div>`
}

export const STATUS_LABEL: Record<string, string> = { publish: 'Published', draft: 'Draft', trash: 'Trash' }

/** 'YYYY-MM-DD HH:MM:SS' → 'YYYY/MM/DD HH:MM' */
export function fmtDate(s: string | null | undefined): string {
  if (!s) return ''
  return s.slice(0, 16).replace(/-/g, '/')
}

/** request.query の値を正の整数にする。 */
export function intParam(v: string | readonly string[] | undefined, fallback = 0): number {
  if (typeof v !== 'string' || !/^[1-9][0-9]{0,8}$/.test(v)) return fallback
  return Number(v)
}

export function strParam(v: string | readonly string[] | undefined): string {
  return typeof v === 'string' ? v : ''
}
