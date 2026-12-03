/**
 * サイトマップ(/sitemap.xml)の URL の一覧。XML は入口(index.php)が組み立てる。
 * トップ・カテゴリー・記事・検索ページ・詳細ページ(読み込み元のリストのレコード)・固定ページ。公開中のものだけ(公開側の DB は公開中しか返さない)。
 */
import { db } from '../lib/db/index.ts'
import type { RecordItem } from '../lib/db/types.ts'

interface Entry { loc: string; lastmod?: string }

const day = (r: RecordItem) => (r.updated_at || r.published_at || '').slice(0, 10)

export async function sitemap(): Promise<Entry[]> {
  const out: Entry[] = [{ loc: '/' }]
  const seen = new Set<string>(['/'])
  const add = (loc: string, lastmod?: string) => {
    if (seen.has(loc)) return
    seen.add(loc)
    out.push(lastmod ? { loc, lastmod } : { loc })
  }
  const list = await db.nodes.get('articles/articles')
  if (list) {
    const cats = await db.categories.list(list.id)
    const byId = new Map(cats.map(c => [c.id, c]))
    const articles = (await db.records.find({ list: list.id, limit: 200 })).items
    for (const c of cats) {
      const items = articles.filter(r => r.categories.some(x => byId.get(x.id)?.path.startsWith(c.path)))
      if (items.length) add('/' + c.slug, items.map(day).sort().pop())
    }
    for (const r of articles) {
      const c = r.categories[0]
      if (!c) continue
      if (r.fields.source) {
        if (r.fields.view === 'search') { add(`/${c.slug}/${r.slug}`, day(r)); continue }
        const src = await db.nodes.get(String(r.fields.source))
        if (!src || src.kind !== 'list') continue
        for (const it of (await db.records.find({ list: src.id, limit: 200 })).items) add(`/${c.slug}/${it.slug}`, day(it))
        continue
      }
      add(r.slug === c.slug ? `/${c.slug}` : `/${c.slug}/${r.slug}`, day(r))
    }
  }
  const pages = await db.nodes.get('pages/pages')
  if (pages && pages.kind === 'list') {
    for (const p of (await db.records.find({ list: pages.id, limit: 200 })).items) if (p.slug !== 'home') add('/' + p.slug, day(p))
  }
  return out
}
