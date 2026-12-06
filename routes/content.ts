/**
 * DB の中身のページ(pages/ に無いパスは入口がここに回す)。URL はカテゴリーの名前の下(TK 決定 2026-12-02)。
 *   /<カテゴリー>          カテゴリーの入口。カテゴリーと同じ slug の記事(例 /ramen は slug が ramen の記事)があればその記事、
 *                          無ければそのカテゴリーの記事の一覧(順位があれば順位の順)。/<カテゴリー>/<カテゴリーの slug> は /<カテゴリー> へ転送
 *   /<カテゴリー>/<slug>    0. slug がカテゴリーの「検索ページの記事」(source があり、項目 view が search の記事)なら、読み込み元のリストを検索するページ。
 *                             絞り込みは、読み込み元のリストの項目のうち searchable の 選択肢(プルダウン)・ラジオボタン・チェックボックス(Any / Yes)と、キーワード(q)。
 *                             GET の ?q=…&area=…&page=2 で受ける(TK 指示 2026-12-03)
 *                          1. カテゴリーに「詳細ページの記事」(項目 source に読み込み元のリストを書いた記事)があれば、
 *                             その slug で読み込み元のリスト(例 ramen/shops)を引き、見つかれば詳細ページの記事の本文をテンプレートにして表示する(TK 指示 2026-12-03)
 *                          2. そうでなければ、その slug の記事のページ(記事がそのカテゴリーか子孫のカテゴリーに入っているときだけ)
 *   詳細ページの記事そのもの(/<カテゴリー>/<その記事の slug>)は 404。カテゴリーの一覧にも出さない。
 *   /(トップ)              固定ページ(仮想データベース pages のリスト pages)の home。本文がテンプレートで、{{settings.x}} はサイトの設定(スカラ site/settings)、
 *                          {{#featured}}…{{/featured}} はサイトの設定の featured_category の子のカテゴリーごとのカード
 *                          (入口の記事か、無ければ最初の記事。{{category}}・{{title}}・{{url}}・{{fields.x}})
 *   /<slug>                カテゴリーでなければ、その slug の固定ページ(home のほか)
 *   /search?q=…            サイト内検索(同じ名前のカテゴリーが無いとき)。記事・固定ページ・詳細ページの読み込み元のリストのレコードを、名前と本文で探す
 * 検索ページとサイト内検索は、結果の部分を region('search') にし、検索フォームとページ送りでその部分だけを取り替える(#46。JS が動かなければ普通の画面遷移)。
 * 普通の記事の本文に {{search_form}} と書くと、そこにカテゴリーの検索ページのフォームが入る(/ramen の Top 10 の記事など)。
 * 記事は仮想データベース articles のリスト articles。公開中のものだけが見える(DB の層が公開側を読み取りだけにしている)。
 * ページの有無の判定(404)は、ここ(render の中)で行う。
 */
import { html, request, notFound, redirect, HTML, type SafeHtml } from 'sitepress'
import { region } from 'nodephp:html'
import { db } from '../lib/db/index.ts'
import type { Block, CategoryDef, FieldDef, NodeDef, RecordFull, RecordItem } from '../lib/db/types.ts'
import { renderBlocks } from '../lib/recordView.ts'
import { layout } from '../lib/site/layout.ts'
import { renderTemplate, blocksHtml, render as renderTpl, recordScope, valuesScope } from '../lib/site/template.ts'

const LIST = 'articles/articles'
/** 固定ページ */
const PAGES = 'pages/pages'
const HOME = 'home'
const SLUG = /^[A-Za-z0-9_-]{1,64}$/
/** 検索ページの 1 ページの件数 */
const PER_PAGE = 10

export async function render() {
  if (request.path === '/index') return homePage()
  const parts = request.path.split('/').filter(p => p !== '')
  if (parts.length < 1 || parts.length > 2 || !parts.every(p => SLUG.test(p))) notFound()
  const list = await db.nodes.get(LIST)
  if (!list) notFound()
  const cats = await db.categories.list(list!.id)
  const cat = cats.find(c => c.slug === parts[0])
  if (!cat) {
    if (parts.length === 1 && parts[0] === 'search') return siteSearch(list!.id)
    if (parts.length === 1 && parts[0] !== HOME) return fixedPage(parts[0])
    notFound()
  }
  return parts.length === 1 ? categoryPage(list!.id, cat!) : postPage(list!.id, cat!, cats, parts[1])
}

/** 固定ページを slug で引く(無ければ null) */
async function pageRecord(slug: string): Promise<RecordFull | null> {
  const pages = await db.nodes.get(PAGES)
  if (!pages || pages.kind !== 'list') return null
  const hit = (await db.records.find({ list: pages.id, where: { slug }, limit: 1 })).items[0]
  return hit ? db.records.get(hit.id) : null
}

/** サイトの設定(スカラ site/settings)の値を {{settings.x}} で使えるようにする */
async function settingsScope(): Promise<Record<string, [string, 'text']>> {
  const out: Record<string, [string, 'text']> = {}
  const s = await db.scalar('site/settings')
  for (const [k, v] of Object.entries(s?.fields ?? {})) out['settings.' + k] = [v === null || v === undefined ? '' : String(v), 'text']
  return out
}

/** トップ: 固定ページ home の本文がテンプレート */
async function homePage() {
  const page = await pageRecord(HOME)
  if (!page) notFound()
  const settings = await settingsScope()
  const list = await db.nodes.get(LIST)
  const featured = list ? await featuredCards(list.id, settings['settings.featured_category']?.[0] ?? '') : []
  const top = valuesScope(settings, {}, recordScope(page!, [], '/'))
  const scope = valuesScope({}, { featured: featured.map(f => recordScope(f.rec, f.fields, f.url, valuesScope({ category: [f.cat.name, 'text'] }, {}, top))) }, top)
  return layout({ title: '', body: renderTpl(blocksHtml(page!.body), scope) })
}

/** トップのカード: featured_category の子のカテゴリーごとに、入口の記事(slug が同じ)か、無ければ最初の記事 */
async function featuredCards(listId: number, parentSlug: string): Promise<{ cat: CategoryDef; rec: RecordItem; url: string; fields: FieldDef[] }[]> {
  const cats = await db.categories.list(listId)
  const parent = cats.find(c => c.slug === parentSlug)
  if (!parent) return []
  const fields = await db.fields.list(listId)
  const out: { cat: CategoryDef; rec: RecordItem; url: string; fields: FieldDef[] }[] = []
  for (const cat of cats.filter(c => c.parent_id === parent.id)) {
    const items = (await db.records.find({ list: listId, category: cat.id, limit: 50 })).items.filter(r => !r.fields.source).sort(byRank)
    const rec = items.find(r => r.slug === cat.slug) ?? items[0]
    if (rec) out.push({ cat, rec, url: rec.slug === cat.slug ? `/${cat.slug}` : `/${cat.slug}/${rec.slug}`, fields })
  }
  return out
}

/** 固定ページ(home のほか)。本文はそのまま出す */
async function fixedPage(slug: string) {
  const r = await pageRecord(slug)
  if (!r) notFound()
  const body = html`
<main class="max-w-4xl mx-auto px-4 py-12">
  <h2 class="text-4xl font-bold mb-8">${r!.title}</h2>
  <div class="text-gray-700 text-lg mb-8 space-y-4 [&_a]:text-red-600 [&_a:hover]:underline">${renderBlocks(r!.body)}</div>
</main>`
  return layout({ title: r!.title, body, description: excerptOf(r!) })
}

/** 順位(rank)があるものは順位の順、無いものはその後ろに新しい順 */
function byRank(a: RecordItem, b: RecordItem): number {
  const ra = typeof a.fields.rank === 'number' ? a.fields.rank : Infinity
  const rb = typeof b.fields.rank === 'number' ? b.fields.rank : Infinity
  return ra === rb ? 0 : ra < rb ? -1 : 1
}

async function categoryPage(listId: number, cat: CategoryDef) {
  // カテゴリーと同じ slug の記事が入口
  const landing = (await db.records.find({ list: listId, category: cat.id, where: { slug: cat.slug }, limit: 1 })).items[0]
  if (landing && !landing.fields.source) return articlePage(cat, (await db.records.get(landing.id))!, true)
  const res = await db.records.find({ list: listId, category: cat.id, limit: 200 })
  const items = res.items.filter(r => !r.fields.source).sort(byRank)
  const body = html`
<main class="max-w-4xl mx-auto px-4 py-12">
  <h2 class="text-4xl font-bold mb-8 text-center">${cat.name}</h2>
  ${cat.description ? html`<p class="text-center text-gray-600 mb-12">${cat.description}</p>` : ''}
  <div class="space-y-8">
    ${items.length === 0 ? html`<p class="text-center text-gray-600">No articles yet.</p>` : items.map(r => html`
    <div class="bg-white rounded-lg shadow-md p-6 flex items-start gap-6">
      ${typeof r.fields.eyecatch === 'string' && r.fields.eyecatch
        ? html`<img src="${r.fields.eyecatch}" alt="" class="w-32 h-32 flex-shrink-0 object-cover rounded-lg">`
        : html`<div class="bg-gray-300 w-32 h-32 flex-shrink-0 flex items-center justify-center text-gray-600 rounded-lg">Now Printing</div>`}
      <div>
        <h3 class="text-2xl font-semibold mb-2"><a href="/${cat.slug}/${r.slug}" class="text-red-600 hover:underline">${typeof r.fields.rank === 'number' ? `${r.fields.rank}. ` : ''}${r.title}</a></h3>
        ${r.fields.excerpt ? html`<p class="text-gray-700">${String(r.fields.excerpt)}</p>` : ''}
      </div>
    </div>`)}
  </div>
</main>`
  return layout({ title: cat.name, body, description: cat.description })
}

/** 記事がこのカテゴリー(か子孫)に入っているか */
const inCategory = (r: RecordItem, cat: CategoryDef, cats: CategoryDef[]) => r.categories.some(c => cats.find(x => x.id === c.id)?.path.startsWith(cat.path))

/** カテゴリーの、source を書いた記事(詳細ページ・検索ページの記事) */
async function dataPages(listId: number, cat: CategoryDef): Promise<RecordItem[]> {
  const hasSource = (await db.fields.list(listId)).some(f => f.key === 'source')
  return hasSource ? (await db.records.find({ list: listId, category: cat.id, where: { source: { ne: null } }, limit: 10 })).items : []
}

const isSearch = (r: RecordItem) => r.fields.view === 'search'

/** 読み込み元のリスト(無ければ null) */
async function sourceList(r: RecordItem): Promise<NodeDef | null> {
  const src = await db.nodes.get(String(r.fields.source))
  return src && src.kind === 'list' ? src : null
}

async function postPage(listId: number, cat: CategoryDef, cats: CategoryDef[], slug: string) {
  const pages = await dataPages(listId, cat)
  // 0. 検索ページの記事
  const search = pages.find(d => isSearch(d) && d.slug === slug)
  if (search) {
    const src = await sourceList(search)
    if (src) return searchPage(cat, (await db.records.get(search.id))!, src)
  }
  // 1. 詳細ページの記事があれば、slug で読み込み元のリストを引く
  for (const d of pages.filter(d => !isSearch(d))) {
    const src = await sourceList(d)
    if (!src) continue
    const hit = (await db.records.find({ list: src.id, where: { slug }, limit: 1 })).items[0]
    if (hit) return detailPage(cat, (await db.records.get(d.id))!, (await db.records.get(hit.id))!, await db.fields.list(src.id))
  }
  // 2. その slug の記事(カテゴリーの入口の記事は /<カテゴリー> で出す)
  if (slug === cat.slug) redirect('/' + cat.slug, 301)
  const res = await db.records.find({ list: listId, where: { slug }, limit: 1 })
  const hit = res.items[0]
  if (!hit || hit.fields.source || !inCategory(hit, cat, cats)) notFound()
  return articlePage(cat, (await db.records.get(hit!.id))!, false)
}

/** 記事のページ。landing はカテゴリーの入口として出すとき(「Back to List」を出さない) */
async function articlePage(cat: CategoryDef, r: RecordFull, landing: boolean) {
  const eyecatch = typeof r.fields.eyecatch === 'string' && r.fields.eyecatch ? r.fields.eyecatch : ''
  const body = html`
<main class="max-w-4xl mx-auto px-4 py-12">
  <h2 class="text-4xl font-bold mb-8">${r.title}</h2>
  ${eyecatch
    ? html`<img src="${eyecatch}" alt="" class="w-full h-64 object-cover mb-8 rounded-lg">`
    : html`<div class="bg-gray-300 w-full h-64 flex items-center justify-center text-gray-600 mb-8 rounded-lg">Now Printing</div>`}
  <div class="text-gray-700 text-lg mb-8 space-y-4 [&_a]:text-red-600 [&_a:hover]:underline [&_ol]:list-decimal [&_ol]:pl-6">${await articleBody(cat, r.body)}</div>
  ${landing ? '' : html`<a href="/${cat.slug}" class="bg-red-600 text-white px-6 py-3 rounded-lg hover:bg-red-700">Back to List</a>`}
</main>`
  return layout({
    title: r.title, body, description: excerptOf(r), image: eyecatch || null,
    path: landing ? '/' + cat.slug : `/${cat.slug}/${r.slug}`,
    nav: landing ? undefined : [{ label: 'Back to List', href: '/' + cat.slug }],
  })
}

/**
 * 詳細ページ: 詳細ページの記事の本文がテンプレート。{{title}}・{{body}}・{{fields.x}} などに、読み込み元のレコード(例 ラーメン店)を差し込む。
 * ページ共通の枠(ヘッダー・フッター)だけはコード(lib/site/layout.ts)。
 */
async function detailPage(cat: CategoryDef, page: RecordFull, item: RecordFull, itemFields: FieldDef[]) {
  const body = renderTemplate(blocksHtml(page.body), item, itemFields, `/${cat.slug}/${item.slug}`)
  return layout({
    title: item.title, body, description: excerptOf(item), image: typeof item.fields.image === 'string' ? item.fields.image : null,
    nav: [{ label: 'Back to List', href: '/' + cat.slug }],
  })
}

/** 普通の記事の本文。{{search_form}} があれば、カテゴリーの検索ページのフォームを入れる(検索ページが無ければ消す) */
async function articleBody(cat: CategoryDef, blocks: Block[]): Promise<SafeHtml> {
  if (!blocks.some(b => b.html.includes('{{search_form}}'))) return renderBlocks(blocks)
  const list = (await db.nodes.get(LIST))!
  const search = (await dataPages(list.id, cat)).find(isSearch)
  const src = search ? await sourceList(search) : null
  const slots: Record<string, SafeHtml> = {}
  if (search && src) slots.search_form = searchForm(`/${cat.slug}/${search.slug}`, filterFields(await db.fields.list(src.id)), readFilters([]))
  return html`${blocks.map(b => HTML.sanitize(b.html.split('{{search_form}}').join('<sp-slot name="search_form"></sp-slot>'), slots))}`
}

// ---- 検索ページ

/** 絞り込みに使う項目: searchable の 選択肢・ラジオボタン・チェックボックス */
const filterFields = (fields: FieldDef[]) => fields.filter(f => f.searchable && (f.input === 'select' || f.input === 'radio' || f.input === 'checkbox'))

interface Filters { q: string; values: Record<string, string>; page: number }

/** クエリから検索の条件を読む。選択肢に無い値は無視する */
function readFilters(filters: FieldDef[]): Filters {
  const q = String(request.query.q ?? '').trim().slice(0, 100)
  const values: Record<string, string> = {}
  for (const f of filters) {
    const v = String(request.query[f.key] ?? '')
    if (f.input === 'checkbox' ? v === '1' : f.options.some(o => o.value === v)) values[f.key] = v
  }
  const n = Number(request.query.page ?? '1')
  return { q, values, page: Number.isSafeInteger(n) && n >= 1 ? n : 1 }
}

/** 検索の条件の URL(page は 2 以上のときだけ付ける) */
function searchUrl(action: string, f: Filters, page: number): string {
  const qs: string[] = []
  if (f.q !== '') qs.push('q=' + encodeURIComponent(f.q))
  for (const [k, v] of Object.entries(f.values)) qs.push(encodeURIComponent(k) + '=' + encodeURIComponent(v))
  if (page > 1) qs.push('page=' + page)
  return qs.length ? `${action}?${qs.join('&')}` : action
}

const INPUT_CLASS = 'w-full border border-gray-300 rounded px-3 py-2 bg-white'

/** 切り替えの印(region の中で使う部品だけに付ける) */
const navAttr = (nav: string) => (nav ? html` data-np-nav="${nav}"` : '')

/**
 * 検索フォーム(コードで作る部品)。選択肢はプルダウン、チェックボックスは Any / Yes のプルダウン、ラジオボタンは All 付きのラジオボタン。
 * nav は切り替える region の名前(検索ページの中で使うとき)。記事の本文に入れるときは空で、普通に検索ページへ移る。
 */
function searchForm(action: string, filters: FieldDef[], f: Filters, nav = ''): SafeHtml {
  const label = (text: string, input: SafeHtml) => html`<label class="block"><span class="block text-sm font-semibold mb-1">${text}</span>${input}</label>`
  const selects = filters.filter(x => x.input !== 'radio').map(x => {
    const v = f.values[x.key] ?? ''
    const opts = x.input === 'checkbox' ? [{ value: '1', label: 'Yes' }] : x.options
    return label(x.label, html`<select name="${x.key}" class="${INPUT_CLASS}"><option value="">Any</option>${opts.map(o => html`<option value="${o.value}"${o.value === v ? html` selected` : ''}>${o.label}</option>`)}</select>`)
  })
  const radios = filters.filter(x => x.input === 'radio').map(x => {
    const v = f.values[x.key] ?? ''
    const opts = [{ value: '', label: 'All' }, ...x.options]
    return html`<fieldset class="mt-4"><legend class="text-sm font-semibold mb-1">${x.label}</legend><div class="flex flex-wrap gap-6">${opts.map(o => html`<label class="inline-flex items-center gap-2"><input type="radio" name="${x.key}" value="${o.value}"${o.value === v ? html` checked` : ''}> ${o.label}</label>`)}</div></fieldset>`
  })
  return html`<form method="get" action="${action}"${navAttr(nav)} class="bg-white rounded-lg shadow-md p-6 mb-8 text-base text-gray-800">
  <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">${label('Keyword', html`<input type="search" name="q" value="${f.q}" maxlength="100" class="${INPUT_CLASS}">`)}${selects}</div>
  ${radios}
  <div class="mt-6 flex items-center gap-4"><button type="submit" class="bg-red-600 text-white px-6 py-2 rounded-lg hover:bg-red-700">Search</button><a href="${action}"${navAttr(nav)} class="text-red-600 hover:underline">Clear</a></div>
</form>`
}

/** ページ送り(コードで作る部品) */
function pager(action: string, f: Filters, pages: number, nav = ''): SafeHtml {
  if (pages <= 1) return html``
  const nums = Array.from({ length: pages }, (_, i) => i + 1)
  return html`<nav class="flex flex-wrap justify-center gap-2 mt-8" aria-label="Pages">${nums.map(n => n === f.page
    ? html`<span class="px-4 py-2 rounded bg-red-600 text-white" aria-current="page">${n}</span>`
    : html`<a href="${searchUrl(action, f, n)}"${navAttr(nav)} class="px-4 py-2 rounded bg-white shadow hover:bg-gray-100">${n}</a>`)}</nav>`
}

/**
 * 検索ページ: 検索ページの記事の本文がテンプレート。{{search_form}}・{{pager}}・{{total}}・{{q}}・{{#items}}…{{/items}} に結果を差し込む。
 * 並びは順位(rank)のあるものが先、ほかは名前の順。
 */
async function searchPage(cat: CategoryDef, page: RecordFull, src: NodeDef) {
  const fields = await db.fields.list(src.id)
  const filters = filterFields(fields)
  const f = readFilters(filters)
  const where: Record<string, string> = { ...f.values }
  const res = await db.records.find({ list: src.id, search: f.q, where, limit: 200 })
  const items = res.items.sort((a, b) => byRank(a, b) || a.title.localeCompare(b.title))
  const pages = Math.max(1, Math.ceil(items.length / PER_PAGE))
  if (f.page > pages) notFound()
  const action = `/${cat.slug}/${page.slug}`
  const shown = items.slice((f.page - 1) * PER_PAGE, f.page * PER_PAGE)
  const top = valuesScope(
    {
      total: [String(items.length), 'text'],
      q: [f.q, 'text'],
      searched: [f.q !== '' || Object.keys(f.values).length > 0 ? '1' : '', 'text'],
      search_form: ['', 'slot'],
      pager: ['', 'slot'],
    },
    {},
    recordScope(page, [], action),
  )
  const scope = valuesScope({}, { items: shown.map(r => recordScope(r, fields, `/${cat.slug}/${r.slug}`, top)) }, top)
  const body = region('search', renderTpl(blocksHtml(page.body), scope, { search_form: searchForm(action, filters, f, 'search'), pager: pager(action, f, pages, 'search') }))
  // 絞り込んだ結果・2 ページ目以降は検索エンジンに載せない
  const searched = f.q !== '' || Object.keys(f.values).length > 0 || f.page > 1
  return layout({ title: page.title, body, description: excerptOf(page), noindex: searched })
}

/** 説明: 項目 excerpt があればそれ、無ければ本文の文字の先頭 */
function excerptOf(r: RecordFull): string {
  const ex = r.fields.excerpt
  if (typeof ex === 'string' && ex.trim() !== '') return ex.trim()
  return HTML.text(blocksHtml(r.body).replace(/\{\{[^}]*\}\}/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 160)
}

// ---- サイト内検索

interface Hit { title: string; url: string; excerpt: string; kind: string }

async function siteSearch(listId: number) {
  const q = String(request.query.q ?? '').trim().slice(0, 100)
  const n = Number(request.query.page ?? '1')
  const page = Number.isSafeInteger(n) && n >= 1 ? n : 1
  const hits: Hit[] = []
  if (q !== '') {
    const ex = (r: RecordItem) => (typeof r.fields.excerpt === 'string' ? r.fields.excerpt : '')
    for (const r of (await db.records.find({ list: listId, search: q, limit: 200 })).items) {
      const c = r.categories[0]
      if (!c) continue
      if (r.fields.source) continue // 詳細ページ・検索ページの記事はテンプレートなので出さない(中身は下で読み込み元から探す)
      hits.push({ title: r.title, url: r.slug === c.slug ? `/${c.slug}` : `/${c.slug}/${r.slug}`, excerpt: ex(r), kind: c.name })
    }
    // 詳細ページの読み込み元(例 ラーメン店)。項目 source が無いリストでは探さない(管理画面で項目を消しても検索が落ちないように)
    const hasSource = (await db.fields.list(listId)).some(f => f.key === 'source')
    for (const d of hasSource ? (await db.records.find({ list: listId, where: { source: { ne: null } }, limit: 20 })).items : []) {
      const c = d.categories[0]
      if (!c || d.fields.view === 'search') continue
      const src = await sourceList(d)
      if (!src) continue
      for (const r of (await db.records.find({ list: src.id, search: q, limit: 200 })).items) hits.push({ title: r.title, url: `/${c.slug}/${r.slug}`, excerpt: ex(r), kind: src.title })
    }
    const pages = await db.nodes.get(PAGES)
    if (pages && pages.kind === 'list') {
      for (const r of (await db.records.find({ list: pages.id, search: q, limit: 50 })).items) if (r.slug !== HOME) hits.push({ title: r.title, url: '/' + r.slug, excerpt: ex(r), kind: 'Page' })
    }
  }
  const pagesN = Math.max(1, Math.ceil(hits.length / PER_PAGE))
  if (page > pagesN) notFound()
  const shown = hits.slice((page - 1) * PER_PAGE, page * PER_PAGE)
  const url = (p: number) => `/search?q=${encodeURIComponent(q)}${p > 1 ? '&page=' + p : ''}`
  const body = html`
<main class="max-w-4xl mx-auto px-4 py-12">
  <h2 class="text-4xl font-bold mb-8">Search</h2>
  ${region('search', html`<form method="get" action="/search" data-np-nav="search" class="flex gap-2 mb-8">
    <input type="search" name="q" value="${q}" maxlength="100" placeholder="Search activities, ramen shops…" class="flex-1 border border-gray-300 rounded px-3 py-2 bg-white" aria-label="Keyword">
    <button type="submit" class="bg-red-600 text-white px-6 py-2 rounded-lg hover:bg-red-700">Search</button>
  </form>
  ${q === '' ? '' : html`<p class="text-gray-600 mb-6">Results for “${q}”: ${hits.length}</p>`}
  <div class="space-y-6">${shown.map(h => html`
    <div class="bg-white rounded-lg shadow-md p-6">
      <p class="text-xs text-gray-500 mb-1">${h.kind}</p>
      <h3 class="text-2xl font-semibold mb-2"><a href="${h.url}" class="text-red-600 hover:underline">${h.title}</a></h3>
      ${h.excerpt ? html`<p class="text-gray-700">${h.excerpt}</p>` : ''}
    </div>`)}
    ${q !== '' && hits.length === 0 ? html`<p class="text-gray-600">Nothing matched your search. Try other words.</p>` : ''}
  </div>
  ${pagesN > 1 ? html`<nav class="flex flex-wrap justify-center gap-2 mt-8" aria-label="Pages">${Array.from({ length: pagesN }, (_, i) => i + 1).map(p => p === page
    ? html`<span class="px-4 py-2 rounded bg-red-600 text-white" aria-current="page">${p}</span>`
    : html`<a href="${url(p)}" data-np-nav="search" class="px-4 py-2 rounded bg-white shadow hover:bg-gray-100">${p}</a>`)}</nav>` : ''}`)}
</main>`
  return layout({ title: q ? `Search: ${q}` : 'Search', body, noindex: true })
}
