/**
 * 公開側の共通の枠(ヘッダー・フッター)。
 * 文言はサイトの設定(スカラ site/settings)から読む。見た目の部品(Tailwind CSS)は外部の CDN から読む(デザイン用の部品)。
 */
import { html, request, site, type SafeHtml } from 'sitepress'
import { db } from '../db/index.ts'

export interface MenuItem { label: string; href: string }
export interface SiteSettings { site_name: string; page_title: string; copyright: string; menu: MenuItem[]; description: string; hero_image: string }

/** メニュー(サイトの設定 menu。1 行に「表示名|URL」)。URL はサイト内のパス(/…)か http・https だけ */
export function parseMenu(text: string): MenuItem[] {
  const out: MenuItem[] = []
  for (const line of text.split('\n')) {
    const i = line.indexOf('|')
    if (i < 0) continue
    const label = line.slice(0, i).trim()
    const href = line.slice(i + 1).trim()
    if (label === '' || label.length > 50) continue
    if (!/^\/(?![\/\\])[^\s]*$/.test(href) && !/^https?:\/\/[^\s]+$/i.test(href)) continue
    out.push({ label, href })
  }
  return out.slice(0, 10)
}

export async function settings(): Promise<SiteSettings> {
  const s = (await db.scalar('site/settings'))?.fields ?? {}
  const str = (v: unknown, d: string) => (typeof v === 'string' && v !== '' ? v : d)
  return {
    site_name: str(s.site_name, 'My Site'),
    page_title: str(s.page_title, 'My Site'),
    copyright: str(s.copyright, ''),
    menu: parseMenu(str(s.menu, '')),
    description: str(s.description, ''),
    hero_image: str(s.hero_image, ''),
  }
}

export interface LayoutOptions {
  title: string
  body: SafeHtml
  /** メニューの後ろに足すリンク(「Back to List」など) */
  nav?: MenuItem[]
  /** 検索エンジン・SNS 向けの説明(無ければサイトの設定 description) */
  description?: string
  /** SNS 向けの画像(サイト内のパスか http・https) */
  image?: string | null
  /** 検索エンジンに載せない(404・検索結果など) */
  noindex?: boolean
  /** canonical のパス(無ければ今のパス。クエリは付けない) */
  path?: string
}

/** サイト内のパスを絶対 URL にする(site.url が無ければパスのまま) */
export const absUrl = (p: string): string => (/^https?:\/\//i.test(p) ? p : site.url + p)

export async function layout(o: LayoutOptions): Promise<SafeHtml> {
  const s = await settings()
  const title = o.title ? `${o.title} - ${s.site_name}` : s.page_title
  const description = (o.description ?? '').trim().slice(0, 300) || s.description
  const path = o.path ?? (request.path === '/index' ? '/' : request.path)
  const image = o.image && (/^\/(?![\/\\])/.test(o.image) || /^https?:\/\//i.test(o.image)) ? o.image : s.hero_image
  const menu = s.menu.length ? s.menu : [{ label: 'Home', href: '/' }]
  const nav = [...menu, ...(o.nav ?? [])]
  return html`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title}</title>
${description ? html`<meta name="description" content="${description}">` : ''}
${o.noindex ? html`<meta name="robots" content="noindex">` : html`<link rel="canonical" href="${absUrl(path)}">`}
<meta property="og:type" content="${path === '/' ? 'website' : 'article'}">
<meta property="og:site_name" content="${s.site_name}">
<meta property="og:title" content="${o.title || s.page_title}">
${description ? html`<meta property="og:description" content="${description}">` : ''}
<meta property="og:url" content="${absUrl(path)}">
${image ? html`<meta property="og:image" content="${absUrl(image)}"><meta name="twitter:card" content="summary_large_image">` : html`<meta name="twitter:card" content="summary">`}
<script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-gray-100 text-gray-900">
<header class="bg-white shadow-sm sticky top-0 z-50">
  <nav class="max-w-6xl mx-auto px-4 py-4 flex justify-between items-center">
    <h1 class="text-2xl font-bold text-red-600"><a href="/">${s.site_name}</a></h1>
    <ul class="flex space-x-6">${nav.map(n => html`<li><a href="${n.href}" class="hover:text-red-600">${n.label}</a></li>`)}</ul>
  </nav>
</header>
${o.body}
<footer class="bg-gray-800 text-white py-8 mt-12">
  <div class="max-w-6xl mx-auto px-4 text-center"><p>${s.copyright}</p></div>
</footer>
</body>
</html>`
}
