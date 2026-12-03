/**
 * サイトの投稿データ(seed/site.ts)を DB に取り込む。管理画面のダッシュボードが、空の DB を初期化したときに 1 回だけ呼ぶ。
 * seed/site.ts はサイトごとのもので、公開リポジトリには含めない(鉄の掟 2026-12-04)。無ければ何も取り込まない。
 * - 投稿 13 件・カテゴリー・項目(抜粋・順位・アイキャッチ)は articles/articles に入れる。
 * - サイトの設定は、仮想データベース site のスカラ settings に入れる(項目は設定の名前を英小文字にしたもの)。
 * - 固定ページ(トップの home)は pages/pages に入れる。
 */
import { db } from './index.ts'

/** seed/site.ts を読む。無ければ null(ほかの誤りはそのまま投げる) */
async function loadSeed(): Promise<any | null> {
  try {
    return await import('../../seed/site.ts')
  } catch (e) {
    if (String((e as any)?.message ?? e).includes('Cannot find module')) return null
    throw e
  }
}

/** サイトの投稿データがあるか */
export async function hasSeed(): Promise<boolean> {
  return (await loadSeed()) !== null
}

/** 'siteName' → 'site_name'。'title' は予約語なので 'page_title' */
const keyOf = (k: string) => (k === 'title' ? 'page_title' : k.replace(/[A-Z]/g, m => '_' + m.toLowerCase()))

/** 'siteName' → 'Site Name' */
const labelOf = (k: string) => k.replace(/([A-Z])/g, ' $1').replace(/^./, m => m.toUpperCase())

/** ISO 8601('2026-09-28T09:00:00+09:00')→ 'YYYY-MM-DD HH:MM:SS'(日本時間のまま) */
const localTime = (s: string) => s.slice(0, 19).replace('T', ' ')

/** @return 取り込んだ投稿の件数 */
export async function importSeed(): Promise<number> {
  const seed = await loadSeed()
  if (!seed) return 0
  const list = await db.nodes.get(seed.list)
  if (!list) throw new Error(`seed: list ${seed.list} not found`)
  for (const f of seed.fields) {
    await db.fields.save(list.id, { key: f.key, label: f.label, input: f.input, options: 'options' in f ? f.options : '', required: f.required, list_show: f.listShow, searchable: f.searchable })
  }
  const catIds: Record<string, number> = {}
  for (const c of seed.categories) {
    const r = await db.categories.save(list.id, { name: c.name, slug: c.slug, sort: c.sort, parent_id: c.parent ? catIds[c.parent] : 0 })
    if (!r.ok) throw new Error('seed: category ' + c.slug + ': ' + JSON.stringify(r.errors))
    catIds[c.slug] = r.id!
  }
  await importShops()
  let n = 0
  for (const p of seed.posts) {
    const r = await db.records.save({
      list_id: list.id, title: p.title, slug: p.slug, status: p.status, published_at: localTime(p.publishedAt), body: p.body,
      fields: { ...p.fields }, categories: p.categories.map(s => catIds[s]),
    })
    if (!r.ok) throw new Error('seed: post ' + p.slug + ': ' + JSON.stringify(r.errors))
    n++
  }
  // 固定ページ(トップ home など)
  const pagesList = await db.nodes.get('pages/pages')
  if (pagesList) {
    for (const pg of seed.pages) {
      const r = await db.records.save({ list_id: pagesList.id, title: pg.title, slug: pg.slug, status: 'publish', body: pg.body })
      if (!r.ok) throw new Error('seed: page ' + pg.slug + ': ' + JSON.stringify(r.errors))
    }
  }
  // サイトの設定
  const site = await db.nodes.create({ kind: 'dir', slug: 'site', title: 'Site', sort: 3 })
  const settings = await db.nodes.create({ parent_id: site.id, kind: 'scalar', slug: 'settings', title: 'Site Settings', config: { has_body: false } })
  if (!settings.ok) throw new Error('seed: settings: ' + JSON.stringify(settings.errors))
  const values: Record<string, string> = {}
  for (const [k, v] of Object.entries(seed.settings)) {
    await db.fields.save(settings.id!, { key: keyOf(k), label: labelOf(k), input: k === 'heroImage' ? 'image' : k === 'menu' || k === 'description' ? 'textarea' : 'text' })
    values[keyOf(k)] = v
  }
  const r = await db.records.save({ list_id: settings.id!, title: 'Site Settings', status: 'publish', fields: values })
  if (!r.ok) throw new Error('seed: settings: ' + JSON.stringify(r.errors))
  return n
}

/**
 * ラーメン店の DB(ramen/shops)を作って店を入れる。すでにあるもの(仮想データベース・リスト・項目・同じ slug の店)は作らない。
 * すでにある店で、値が空の項目は seed の値で埋める(属性の項目を後から足したとき用)。
 * @return 入れた店の件数
 */
export async function importShops(): Promise<number> {
  const seed = await loadSeed()
  if (!seed) return 0
  const sl = seed.shopList
  let vdb = await db.nodes.get(sl.vdb)
  if (!vdb) {
    const r = await db.nodes.create({ kind: 'dir', slug: sl.vdb, title: sl.vdbTitle, sort: 2 })
    if (!r.ok) throw new Error('seed: ramen: ' + JSON.stringify(r.errors))
    vdb = await db.nodes.get(r.id!)
  }
  let list = await db.nodes.get(`${sl.vdb}/${sl.list}`)
  if (!list) {
    const r = await db.nodes.create({ parent_id: vdb!.id, kind: 'list', slug: sl.list, title: sl.listTitle, config: { has_body: true } })
    if (!r.ok) throw new Error('seed: shops: ' + JSON.stringify(r.errors))
    list = await db.nodes.get(r.id!)
  }
  const have = new Set((await db.fields.list(list!.id)).map(f => f.key))
  for (const f of seed.shopFields) {
    if (!have.has(f.key)) await db.fields.save(list!.id, { key: f.key, label: f.label, input: f.input, options: f.options, list_show: f.listShow, searchable: f.searchable })
  }
  let n = 0
  for (const shop of seed.shops) {
    const found = (await db.records.find({ list: list!.id, where: { slug: shop.slug }, status: 'all', limit: 1 })).items[0]
    if (found) {
      const missing = Object.entries(shop.fields).filter(([k]) => found.fields[k] === null || found.fields[k] === undefined)
      if (missing.length === 0) continue
      const cur = (await db.records.get(found.id))!
      const r = await db.records.save({
        id: cur.id, list_id: list!.id, title: cur.title, slug: cur.slug, status: cur.status === 'publish' ? 'publish' : 'draft', published_at: cur.published_at,
        body: cur.body, fields: { ...cur.fields, ...Object.fromEntries(missing) }, categories: cur.categories.map(c => c.id),
      })
      if (!r.ok) throw new Error('seed: shop ' + shop.slug + ': ' + JSON.stringify(r.errors))
      continue
    }
    const r = await db.records.save({ list_id: list!.id, title: shop.title, slug: shop.slug, status: 'publish', published_at: '2026-09-28 23:45:00', body: shop.body, fields: { ...shop.fields } })
    if (!r.ok) throw new Error('seed: shop ' + shop.slug + ': ' + JSON.stringify(r.errors))
    n++
  }
  return n
}
