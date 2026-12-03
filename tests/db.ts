// DB の層(lib/db)のテスト。tests/run.php が、db push した一時ファイルの sqlite で実行する。
// admin(url) は管理画面として、visitor(url) は公開側として動かす。結果は 'ok  名前' / 'NG  名前 :: 詳細' の行の配列。
import { db, guardUnique, useDatabase } from '../lib/db/index.ts'

let lines: string[] = []
/** 公開側のテストで使う下書きの id */
export let draftId = 0
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
function check(name: string, got: unknown, want: unknown) {
  lines.push(same(got, want) ? 'ok  ' + name : `NG  ${name} :: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`)
}
async function throws(name: string, f: () => Promise<unknown>, part: string) {
  try {
    await f()
    lines.push(`NG  ${name} :: no error`)
  } catch (e) {
    const m = String((e as Error).message ?? e)
    lines.push(m.includes(part) ? 'ok  ' + name : `NG  ${name} :: ${m}`)
  }
}
const firstError = (r: { errors: Record<string, string> }) => Object.keys(r.errors)[0] ?? ''

export async function admin(url: string): Promise<string[]> {
  lines = []
  useDatabase(url)

  // ---- 仮想データベース・ディレクトリ・リスト・スカラ
  check('初期化: articles と pages を作る', await db.init(), true)
  check('初期化は 1 回だけ', await db.init(), false)
  check('最初の仮想データベース', (await db.nodes.vdbs()).map(v => v.path), ['articles', 'pages'])
  const articles = (await db.nodes.get('articles/articles'))!
  check('パスで引ける', [articles.kind, articles.path, articles.vdb_id === (await db.nodes.get('articles'))!.id], ['list', 'articles/articles', true])
  check('最上位にリストは作れない', firstError(await db.nodes.create({ kind: 'list', slug: 'x', title: 'x' })), 'kind')
  check('名前の検査', firstError(await db.nodes.create({ kind: 'dir', slug: 'Bad-Name', title: 'x' })), 'slug')
  const kyoto = await db.nodes.create({ kind: 'dir', slug: 'kyoto', title: '京都' })
  check('仮想データベースを作る', kyoto.ok, true)
  check('名前の重複は不可', firstError(await db.nodes.create({ kind: 'dir', slug: 'kyoto', title: '京都' })), 'slug')
  const shops = await db.nodes.create({ parent_id: kyoto.id, kind: 'list', slug: 'shops', title: '店', config: { url_prefix: 'shops' } })
  const areas = await db.nodes.create({ parent_id: kyoto.id, kind: 'dir', slug: 'areas', title: '地域' })
  const settings = await db.nodes.create({ parent_id: kyoto.id, kind: 'scalar', slug: 'settings', title: 'サイトの設定' })
  check('リスト・ディレクトリ・スカラを作る', [shops.ok, areas.ok, settings.ok], [true, true, true])
  check('リストの中には作れない', firstError(await db.nodes.create({ parent_id: shops.id, kind: 'list', slug: 'x', title: 'x' })), 'parent_id')
  check('ディレクトリの中身', (await db.nodes.children('kyoto')).map(n => `${n.kind}:${n.path}`), ['dir:kyoto/areas', 'scalar:kyoto/settings', 'list:kyoto/shops'])
  check('パンくず', (await db.nodes.ancestors(shops.id!)).map(n => n.path), ['kyoto', 'kyoto/shops'])
  check('中身があるディレクトリは消せない', firstError(await db.nodes.delete(kyoto.id!)), 'id')
  check('URL の先頭の検査', firstError(await db.nodes.update(shops.id!, { config: { url_prefix: '../x' } })), 'url_prefix')
  // 子のリスト(別の仮想データベース。メニューに出さない)
  const menusDb = await db.nodes.create({ kind: 'dir', slug: 'shop_menus', title: '店のメニュー' })
  const menus = await db.nodes.create({ parent_id: menusDb.id, kind: 'list', slug: 'menus', title: 'メニュー', config: { parent_list: shops.id } })
  check('子のリストの仮想データベースは隠れる', (await db.nodes.vdbs()).filter(v => v.hidden).map(v => v.path), ['shop_menus'])
  check('子のリストがわかる', (await db.nodes.childLists(shops.id!)).map(n => n.path), ['shop_menus/menus'])
  check('親にされているリストは消せない', firstError(await db.nodes.delete(shops.id!)), 'id')

  // ---- 項目
  const L = shops.id!
  const price = await db.fields.save(L, { key: 'price', label: '価格', input: 'number', list_show: true })
  check('項目: 数値', [price.ok, price.col], [true, 'f001'])
  check('項目: 選択肢', (await db.fields.save(L, { key: 'area', label: '地域', input: 'select', options: 'north:北\nsouth:南' })).col, 'f002')
  check('項目: HTML', (await db.fields.save(L, { key: 'note', label: 'メモ', input: 'html' })).col, 'f003')
  check('項目: 予約語は不可', firstError(await db.fields.save(L, { key: 'title', label: 'x', input: 'text' })), 'key')
  check('項目: key の重複は不可', firstError(await db.fields.save(L, { key: 'price', label: 'x', input: 'text' })), 'key')
  check('項目の一覧', (await db.fields.list(L)).map(f => f.key + ':' + f.col), ['price:f001', 'area:f002', 'note:f003'])

  // ---- カテゴリー
  const food = await db.categories.save(L, { name: 'Food' })
  const ramen = await db.categories.save(L, { name: 'Ramen', parent_id: food.id })
  const cafe = await db.categories.save(L, { name: 'Cafe', parent_id: food.id })
  check('カテゴリー: 英字の名前からスラッグ', (await db.categories.list(L)).map(c => c.slug + ':' + c.depth), ['food:0', 'cafe:1', 'ramen:1'])
  check('カテゴリー: 自分の子孫を親にできない', firstError(await db.categories.save(L, { id: food.id, name: 'Food', parent_id: ramen.id })), 'parent_id')

  // ---- レコード
  const a = await db.records.save({ list_id: L, title: 'A 店', status: 'publish', body: '<p>おいしい<script>alert(1)</script></p>', fields: { price: '1200', area: 'north', note: '<b>x</b><img src=x onerror=alert(1)>' }, categories: [ramen.id!] })
  const b = await db.records.save({ list_id: L, title: 'B 店 100%', status: 'publish', fields: { price: 800.5 }, categories: [cafe.id!] })
  const cr = await db.records.save({ list_id: L, title: 'C 店', status: 'draft', slug: 'c-shop', fields: { price: '3000' } })
  check('保存', [a.ok, b.ok, cr.ok], [true, true, true])
  const ra = (await db.records.get(a.id!))!
  check('数値は数値として返す', [ra.fields.price, (await db.records.get(b.id!))!.fields.price], [1200, 800.5])
  check('スラッグは自動で id', ra.slug, String(a.id))
  check('本文はサニタイズして保存', ra.body, [{ type: 'classic', html: '<p>おいしい</p>' }])
  check('HTML の項目もサニタイズ', String(ra.fields.note).includes('onerror'), false)
  check('数値の比較(文字として比べる)', (await db.records.find({ list: L, where: { price: { eq: 1200 } } })).items.map(r => r.title), ['A 店'])
  check('並べ替え', (await db.records.find({ list: L, order: { title: 'asc' } })).items.map(r => r.title), ['A 店', 'B 店 100%', 'C 店'])
  check('親カテゴリーで子孫も含めて絞り込み', (await db.records.find({ list: L, category: food.id })).total, 2)
  check('検索(タイトル)', (await db.records.find({ list: L, search: 'B 店' })).total, 1)
  check('検索(本文)', (await db.records.find({ list: 'kyoto/shops', search: 'おいしい' })).items.map(r => r.title), ['A 店'])
  check('検索の % は文字として扱う', (await db.records.find({ list: L, search: '%' })).total, 1)
  check('選択肢に無い値は保存しない', firstError(await db.records.save({ list_id: L, title: 'x', status: 'draft', fields: { area: 'west' } })), 'fields.area')
  check('数値でない値は保存しない', firstError(await db.records.save({ list_id: L, title: 'x', status: 'draft', fields: { price: '12a' } })), 'fields.price')
  check('スラッグの重複は不可', firstError(await db.records.save({ list_id: L, title: 'x', status: 'draft', slug: 'c-shop' })), 'slug')
  {
    // 自動の slug(id)と、手で付けた数字だけの slug がぶつかるとき
    const d1 = await db.records.save({ list_id: L, title: 'x1', status: 'draft' })
    const d2 = await db.records.save({ list_id: L, title: 'x2', status: 'draft', slug: String(d1.id! + 2) })
    const d3 = await db.records.save({ list_id: L, title: 'x3', status: 'draft' })
    check('自動のスラッグが手の slug とぶつかれば -2', [d2.id, d3.id, (await db.records.get(d3.id!))!.slug], [d1.id! + 1, d1.id! + 2, `${d1.id! + 2}-2`])
    const both = await Promise.all([1, 2].map(i => db.records.save({ list_id: L, title: 'y' + i, status: 'draft', slug: 'same-slug' })))
    check('同時に同じ slug で保存しても片方はエラーの文', both.map(r => r.ok ? 'ok' : firstError(r)).sort(), ['ok', 'slug'])
    const many = await Promise.all([1, 2, 3, 4].map(i => db.records.save({ list_id: L, title: 'z' + i, status: 'draft' })))
    check('並行の保存がすべて残る(トランザクションは順に動く)', many.every(r => r.ok) && (await Promise.all(many.map(r => db.records.get(r.id!)))).every(r => r !== null), true)
    await db.records.trash([...both, ...many].filter(r => r.ok).map(r => r.id!))
    await db.records.delete([...both, ...many].filter(r => r.ok).map(r => r.id!))
    // 保存前の確認のあとに別の保存が同じ値を書いた場合: DB の拒否(P2002)を slug のエラーにする。ほかのエラーはそのまま投げる
    const raced = await guardUnique('slug', 'dup', async () => { throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }) })
    check('DB の一意の制約の拒否はエラーの文で返す', [raced.ok, raced.errors.slug], [false, 'dup'])
    await throws('ほかの DB のエラーは投げる', () => guardUnique('slug', 'dup', async () => { throw Object.assign(new Error('Foreign key constraint failed'), { code: 'P2003' }) }), 'Foreign key')
    const k1 = await db.categories.save(L, { name: '一' })
    const k2 = await db.categories.save(L, { name: '二', slug: 'cat-' + (k1.id! + 2) })
    const k3 = await db.categories.save(L, { name: '三' })
    check('カテゴリーの自動スラッグも -2', (await db.categories.list(L)).filter(c => c.id === k3.id).map(c => c.slug), [`cat-${k1.id! + 2}-2`])
    for (const k of [k1, k2, k3]) await db.categories.delete(L, k.id!)
    await db.records.trash([d1.id!, d2.id!, d3.id!])
    await db.records.delete([d1.id!, d2.id!, d3.id!])
  }
  check('存在しないカテゴリーは不可', firstError(await db.records.save({ list_id: L, title: 'x', status: 'draft', categories: [9999] })), 'categories')
  const otherCat = await db.categories.save(articles.id, { name: 'News' })
  check('別のリストのカテゴリーは不可', firstError(await db.records.save({ list_id: L, title: 'x', status: 'draft', categories: [otherCat.id!] })), 'categories')
  check('対応していないブロックは拒否', firstError(await db.records.save({ list_id: L, title: 'x', status: 'draft', body: [{ type: 'raw', html: '<script>' } as any] })), 'body')
  check('画像の URL は http・https かサイト内のパスだけ', firstError(await db.records.normalize({ list_id: L, title: 'x', status: 'draft', fields: {} }).then(() => db.fields.save(L, { key: 'photo', label: '写真', input: 'image' })).then(() => db.records.save({ list_id: L, title: 'x', status: 'draft', fields: { photo: 'javascript:alert(1)' } }))), 'fields.photo')
  await throws('不明な項目での絞り込みは拒否', () => db.records.find({ list: L, where: { nothing: 1 } }), 'unknown field')
  await throws('並べ替えの列名に SQL は書けない', () => db.records.find({ list: L, order: { 'title; DROP TABLE records': 'asc' } }), 'unknown field')
  check('値は SQL にならない', (await db.records.find({ list: L, where: { title: "x' OR '1'='1" } })).total, 0)
  check('表は無事', (await db.records.find({ list: L })).total, 3)

  // ---- 子のリストのレコード
  const m1 = await db.records.save({ list_id: menus.id!, owner_id: a.id, title: 'ラーメン', status: 'publish' })
  check('子のレコードは親のレコードを指す', [m1.ok, (await db.records.find({ list: menus.id!, owner: a.id })).total], [true, 1])
  check('親のレコードが無いと保存できない', firstError(await db.records.save({ list_id: menus.id!, title: 'x', status: 'draft' })), 'owner_id')

  // ---- スカラ
  const S = settings.id!
  await db.fields.save(S, { key: 'site_name', label: 'サイト名', input: 'text' })
  check('スカラは最初は空', await db.scalar('kyoto/settings'), null)
  check('スカラに保存', (await db.records.save({ list_id: S, title: '設定', status: 'publish', fields: { site_name: 'Kyoto' } })).ok, true)
  check('スカラを引く', (await db.scalar('kyoto/settings'))?.fields.site_name, 'Kyoto')
  check('スカラのレコードは 1 件だけ', firstError(await db.records.save({ list_id: S, title: '2 件目', status: 'draft' })), 'list')

  // ---- 版・下書き
  const d1 = await db.records.save({ id: a.id, list_id: L, title: 'A 店(改)', status: 'publish', asDraft: true, body: '<p>新しい</p>', fields: { price: '1300', area: 'north' }, categories: [ramen.id!] })
  check('下書きの版は公開中の内容を変えない', (await db.records.get(a.id!))!.title, 'A 店')
  check('反映していない下書きがわかる', (await db.records.get(a.id!))!.pendingDraft?.id, d1.revision)
  check('版の数', (await db.revisions.list(a.id!)).length, 2)
  const firstRev = (await db.revisions.list(a.id!))[1].id
  check('版の中身', (await db.revisions.get(d1.revision!))!.data.title, 'A 店(改)')
  check('版から復元', (await db.revisions.restore(d1.revision!)).ok, true)
  check('復元した内容', [(await db.records.get(a.id!))!.title, (await db.records.get(a.id!))!.fields.price], ['A 店(改)', 1300])
  check('復元も版として残る', (await db.revisions.list(a.id!)).length, 3)
  check('復元すると古い下書きは「未反映」でなくなる', (await db.records.get(a.id!))!.pendingDraft, null)
  check('最初の版に戻せる', (await db.revisions.restore(firstRev)).ok && (await db.records.get(a.id!))!.title === 'A 店', true)

  // ---- ゴミ箱・削除
  check('ゴミ箱へ', await db.records.trash([b.id!, cr.id!]), 2)
  check('ゴミ箱は一覧(すべて)に出ない', (await db.records.find({ list: L })).total, 1)
  check('件数', (await db.records.find({ list: L })).counts, { all: 1, publish: 1, draft: 0, trash: 2 })
  check('ゴミ箱の中は編集できない', firstError(await db.records.save({ id: b.id, list_id: L, title: 'x', status: 'draft' })), 'id')
  check('ゴミ箱以外は完全削除できない', await db.records.delete([a.id!]), 0)
  check('復元すると下書き', [await db.records.untrash([cr.id!]), (await db.records.get(cr.id!))!.status], [1, 'draft'])
  check('完全に削除', [await db.records.delete([b.id!]), await db.records.get(b.id!)], [1, null])
  check('子のレコードがある親は完全に削除しない', [await db.records.trash([a.id!]), await db.records.delete([a.id!]), (await db.records.get(a.id!)) !== null], [1, 0, true])
  await db.records.untrash([a.id!])
  check('戻したら公開し直せる', (await db.records.save({ id: a.id, list_id: L, title: 'A 店', status: 'publish', fields: { price: '1200' } })).ok, true)

  // ---- 項目の削除・カラムの再利用
  check('項目を消す', (await db.fields.delete(L, 'f002')).ok, true)
  check('項目を消すと値も消える', 'area' in (await db.records.get(a.id!))!.fields, false)
  check('空いたカラムを再利用', (await db.fields.save(L, { key: 'tel', label: '電話', input: 'text' })).col, 'f002')
  check('再利用したカラムに古い値は残らない', (await db.records.get(a.id!))!.fields.tel, null)

  // ---- カテゴリーの削除
  check('カテゴリーを消す', (await db.categories.delete(L, food.id!)).ok, true)
  check('子カテゴリーは 1 つ上へ', (await db.categories.list(L)).map(c => c.slug + ':' + c.depth + ':' + c.path), [`cafe:0:/${cafe.id}/`, `ramen:0:/${ramen.id}/`])
  check('ダッシュボードの最近の更新', (await db.recent(2)).length, 2)

  // ---- 設定と AI の入口のルール
  check('設定: 無ければ既定値', await db.options.get('nothing', 7), 7)
  await db.options.set('x_test', { a: 1 })
  check('設定: 保存して読む(上書き)', [await db.options.get('x_test', null), (await db.options.set('x_test', [2]), await db.options.get('x_test', null))], [{ a: 1 }, [2]])
  await throws('設定: 名前の検査', () => db.options.set('Bad Key', 1), 'invalid option key')
  const { getRules, saveRules, DEFAULT_RULES } = await import('../lib/mcp/rules.ts')
  check('ルール: 既定(公開は可。ゴミ箱・構造の変更は不可)', [await getRules(), DEFAULT_RULES.publish, DEFAULT_RULES.trash, DEFAULT_RULES.structure], [DEFAULT_RULES, true, false, false])
  await saveRules({ ...DEFAULT_RULES, publish: false, extra: true } as any)
  check('ルール: 保存(知らない項目は捨てる)', [(await getRules()).publish, 'extra' in (await getRules())], [false, false])
  await saveRules(DEFAULT_RULES)
  await throws('鍵: ログインしていなければ作れない', () => db.apiKeys.create('x').then(r => { if (!r.ok) throw new Error(Object.values(r.errors)[0]) }), 'Not logged in')
  await throws('鍵の行を引くのは AI の入口だけ', () => db.apiKeys.forPrefix('0123456789ab'), 'only allowed in the MCP endpoint')
  draftId = cr.id!
  return lines
}

export async function visitor(url: string, draft: number): Promise<string[]> {
  lines = []
  useDatabase(url)
  const L = (await db.nodes.get('kyoto/shops'))!.id
  await throws('公開側は保存できない', () => db.records.save({ list_id: L, title: 'x', status: 'publish' }), 'only allowed in the admin')
  await throws('公開側は項目を変えられない', () => db.fields.save(L, { key: 'y', label: 'y', input: 'text' }), 'only allowed in the admin')
  await throws('公開側は版を見られない', () => db.revisions.list(1), 'only allowed in the admin')
  const all = await db.records.find({ list: L, status: 'all' })
  check('公開側は公開中だけ', all.items.map(r => r.status), ['publish'])
  const draft = (await db.records.find({ list: L, status: 'draft' })).total
  check('公開側は status を指定しても公開中だけ', draft, 1)
  const c = await db.records.find({ list: L, where: { slug: 'c-shop' } })
  check('公開側は下書きを find できない', c.total, 0)
  check('公開側は下書きを get できない', [draft > 0, await db.records.get(draft)], [true, null])
  check('公開側は下書きの版の情報を持たない', 'pendingDraft' in (await db.records.get(all.items[0].id))!, false)
  await throws('公開側は設定を読めない', () => db.options.get('mcp_rules', {}), 'only allowed in the admin')
  await throws('公開側は鍵を見られない', () => db.apiKeys.list(), 'only allowed in the admin')
  check('公開側もスカラを読める', (await db.scalar('kyoto/settings'))?.fields.site_name, 'Kyoto')
  return lines
}
