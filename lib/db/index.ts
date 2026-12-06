/**
 * sitepress の DB の層(SITEPRESS.md 4 章)。NodePHP の DB ドライバ(nodephp:db)の上に、ディレクトリサービスを作る。
 *
 * - SQL は書かない。表名・列名はスキーマにあるものだけ、値はドライバがプレースホルダーで渡す。
 * - 汎用カラムは項目の key で指定し、ここで fields の表から実際の列(f001〜)に変換する。登録されていない key は拒む。
 * - 保存する値は入力の種類に合わせてそろえる。HTML は HTML.clean でサニタイズしてから入れる。
 * - 公開側(site.isAdmin が偽)では読み取りだけ。見えるのは公開中のレコードだけ。
 * - 全部 async。画面の側は await で呼ぶ。
 */
import { DB } from 'nodephp:db'
import { HTML, site, auth, mcp } from 'sitepress'
import { schema, col, COLS } from './schema.ts'
import type {
  Block, CategoryDef, Cond, FieldDef, FieldInput, FieldValue, FindOptions, FindResult, Kind, NodeConfig, NodeDef,
  Normalized, RecordFull, RecordInput, RecordItem, RecordStatus, Revision, RevisionFull, SaveResult,
} from './types.ts'

export const INPUTS: FieldInput[] = ['text', 'textarea', 'number', 'date', 'select', 'radio', 'checkbox', 'image', 'html']
const STATUSES: RecordStatus[] = ['draft', 'publish', 'trash']
const NODE_SLUG = /^[a-z][a-z0-9_]{0,31}$/
const ITEM_SLUG = /^[A-Za-z0-9_-]{1,64}$/
const MAX_LIMIT = 200
const MAX_DEPTH = 10
const FIXED_COLS = ['id', 'slug', 'title', 'status', 'sort', 'created_at', 'updated_at', 'published_at']
const RESERVED_KEYS = ['id', 'slug', 'title', 'body', 'status', 'sort', 'type', 'list', 'owner', 'created_at', 'updated_at', 'published_at']
/** 並び順の値(整数だけ。数字でない・小数・大きすぎる値は 0。Infinity を DB に渡すと例外になる) */
/** ID の値(正の整数だけ。それ以外は 0 = 無し) */
const idOf = (v: unknown): number => {
  const n = Number(v)
  return Number.isSafeInteger(n) && n > 0 ? n : 0
}
const sortOf = (v: unknown): number => {
  const n = Number(v)
  return Number.isSafeInteger(n) && Math.abs(n) <= 1_000_000_000 ? n : 0
}

// ------------------------------------------------------------------ 接続

let url: string | undefined
let client: any = null

/** 接続先を差し替える(テスト用)。 */
export function useDatabase(u: string): void {
  url = u
  client = null
}

function c(): any {
  if (client === null) client = new DB(url === undefined ? { schema } : { schema, datasourceUrl: url })
  return client
}

function admin(what: string): void {
  if (!site.isAdmin) throw new Error(`db: ${what} is only allowed in the admin`)
}

/** 日本時間の 'YYYY-MM-DD HH:MM:SS' */
export function now(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

const ok = (extra: Partial<SaveResult> = {}): SaveResult => ({ ok: true, errors: {}, ...extra })
const ng = (errors: Record<string, string>): SaveResult => ({ ok: false, errors })

/** DB の一意の制約(P2002)で拒否されたか */
function isUniqueError(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as any).code === 'P2002'
}

/**
 * 書き込みを実行し、一意の制約で拒否されたら(保存前の確認のあとに、ほかの保存が同じ値を先に書いた場合など)
 * 内部エラーにせず、項目 key のエラーとして返す。重複を防ぐ本体は DB の制約で、保存前の確認は分かりやすい文を出すためのもの。
 */
export async function guardUnique(key: string, message: string, run: () => Promise<SaveResult>): Promise<SaveResult> {
  try {
    return await run()
  } catch (e) {
    if (isUniqueError(e)) return ng({ [key]: message })
    throw e
  }
}

/** 自動で付ける slug: base が空いていればそれ、使われていれば base-2, base-3 …(手で付けた slug とぶつからないように) */
async function freeSlug(taken: (slug: string) => Promise<boolean>, base: string): Promise<string> {
  if (!(await taken(base))) return base
  for (let i = 2; ; i++) if (!(await taken(base + '-' + i))) return base + '-' + i
}

function parseJson<T>(s: unknown, fallback: T): T {
  if (typeof s !== 'string') return fallback
  try {
    const v = JSON.parse(s)
    return v === null || v === undefined ? fallback : v
  } catch {
    return fallback
  }
}

function randomSlug(): string {
  return 'tmp-' + Math.random().toString(16).slice(2, 10) + Date.now().toString(16)
}

/** 画像の URL: http・https か、サイト内のパスだけ(Sanitize::url と同じ判定) */
export function imageUrl(u: string): string | null {
  const s = u.replace(/[\x00-\x20\x7F]+/g, '').trim()
  if (s === '' || s.length > 2048) return null
  const m = /^([a-zA-Z][a-zA-Z0-9+.\-]*):/.exec(s)
  if (m) return ['http', 'https'].includes(m[1].toLowerCase()) ? s : null
  if (s.startsWith('//') || s.includes('\\')) return null
  return s
}

// ------------------------------------------------------------------ ディレクトリ・リスト・スカラ(ノード)

function toNode(r: any, path: string): NodeDef {
  return { id: r.id, kind: r.kind, parent_id: r.parent_id, vdb_id: r.vdb_id, slug: r.slug, title: r.title, sort: r.sort, config: parseJson<NodeConfig>(r.config, {}), path }
}

const NODE_SELECT = { id: true, kind: true, parent_id: true, vdb_id: true, slug: true, title: true, sort: true, config: true }

async function pathOf(r: any): Promise<string> {
  const parts = [r.slug]
  let p = r.parent_id
  for (let i = 0; p !== 0 && i < MAX_DEPTH + 2; i++) {
    const up = await c().record.findUnique({ where: { id: p }, select: { slug: true, parent_id: true } })
    if (!up) break
    parts.unshift(up.slug)
    p = up.parent_id
  }
  return parts.join('/')
}

async function nodeRow(id: number): Promise<any | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null
  const r = await c().record.findUnique({ where: { id }, select: NODE_SELECT })
  return r && r.kind !== 'item' ? r : null
}

/** id かパスでノードを引く。 */
async function getNode(ref: string | number): Promise<NodeDef | null> {
  if (typeof ref === 'number') {
    const r = await nodeRow(ref)
    return r ? toNode(r, await pathOf(r)) : null
  }
  const parts = String(ref).split('/').filter(x => x !== '')
  if (parts.length === 0 || parts.length > MAX_DEPTH + 1) return null
  let parent = 0
  let r: any = null
  for (const slug of parts) {
    r = await c().record.findUnique({ where: { parent_id_slug: { parent_id: parent, slug } }, select: NODE_SELECT })
    if (!r || r.kind === 'item') return null
    parent = r.id
  }
  return toNode(r, parts.join('/'))
}

async function children(ref: string | number): Promise<NodeDef[]> {
  const parent = ref === 0 || ref === '' ? null : await getNode(ref)
  if (ref !== 0 && ref !== '' && !parent) return []
  const rows = await c().record.findMany({
    where: { parent_id: parent ? parent.id : 0, kind: { in: ['dir', 'list', 'scalar'] } },
    select: NODE_SELECT,
    orderBy: [{ sort: 'asc' }, { slug: 'asc' }],
  })
  return rows.map((r: any) => toNode(r, parent ? parent.path + '/' + r.slug : r.slug))
}

/** パンくず(最上位から自分まで) */
async function ancestors(id: number): Promise<NodeDef[]> {
  const out: NodeDef[] = []
  let p = id
  for (let i = 0; p !== 0 && i < MAX_DEPTH + 2; i++) {
    const r = await nodeRow(p)
    if (!r) break
    out.unshift(toNode(r, ''))
    p = r.parent_id
  }
  let path = ''
  for (const n of out) n.path = path = path ? path + '/' + n.slug : n.slug
  return out
}

/** 仮想データベース(最上位のディレクトリ)。hidden は子のリストを置いた仮想データベース(メニューに出さない) */
async function vdbs(): Promise<(NodeDef & { hidden: boolean })[]> {
  const top = await children(0)
  const childLists = await c().record.findMany({ where: { kind: 'list' }, select: { vdb_id: true, config: true } })
  const hidden = new Set<number>()
  for (const l of childLists) if (parseJson<NodeConfig>(l.config, {}).parent_list) hidden.add(l.vdb_id)
  return top.map(n => ({ ...n, hidden: hidden.has(n.id) }))
}

async function depthOf(id: number): Promise<number> {
  return (await ancestors(id)).length
}

function cleanConfig(kind: string, cfg: any, errors: Record<string, string>): NodeConfig {
  const out: NodeConfig = {}
  if (kind === 'list' || kind === 'scalar') {
    out.has_body = cfg?.has_body === undefined ? true : !!cfg.has_body
  }
  if (kind === 'list') {
    const prefix = String(cfg?.url_prefix ?? '').trim()
    if (prefix !== '' && !/^[A-Za-z0-9_-]{1,64}(\/[A-Za-z0-9_-]{1,64}){0,3}$/.test(prefix)) errors.url_prefix = 'Use only letters, numbers, - and _, separated by /'
    out.url_prefix = prefix
    const pl = Number(cfg?.parent_list ?? 0)
    out.parent_list = Number.isSafeInteger(pl) && pl > 0 ? pl : null
  }
  return out
}

/** ディレクトリ・リスト・スカラを作る。最上位にはディレクトリ(仮想データベース)しか作れない。 */
async function createNode(d: { parent_id?: number; kind: string; slug: string; title: string; sort?: number; config?: any }): Promise<SaveResult> {
  admin('nodes.create')
  const parentId = idOf(d.parent_id ?? 0)
  const kind = d.kind
  const slug = String(d.slug ?? '').trim()
  const title = String(d.title ?? '').trim()
  const e: Record<string, string> = {}
  if (!['dir', 'list', 'scalar'].includes(kind)) e.kind = 'Invalid type'
  if (!NODE_SLUG.test(slug)) e.slug = 'The name must start with a lowercase letter and contain only lowercase letters, numbers and _ (up to 32 characters)'
  if (title === '' || title.length > 50) e.title = 'The label must be 1–50 characters'
  let vdb = 0
  if (parentId === 0) {
    if (kind !== 'dir') e.kind = 'Only directories (virtual databases) can be created at the top level'
  } else {
    const p = await nodeRow(parentId)
    if (!p || p.kind !== 'dir') e.parent_id = 'Lists, scalars and directories can only be created inside a directory'
    else {
      vdb = p.vdb_id
      if ((await depthOf(parentId)) >= MAX_DEPTH) e.parent_id = `Up to ${MAX_DEPTH} levels are allowed`
    }
  }
  const config = cleanConfig(kind, d.config, e)
  if (config.parent_list) {
    const pl = await nodeRow(config.parent_list)
    if (!pl || pl.kind !== 'list') e.parent_list = 'Parent list not found'
  }
  if (!e.slug && (await c().record.findUnique({ where: { parent_id_slug: { parent_id: parentId, slug } }, select: { id: true } }))) e.slug = 'This name already exists'
  if (Object.keys(e).length) return ng(e)
  const t = now()
  return guardUnique('slug', 'This name already exists', () => c().$transaction(async (tx: any) => {
    const r = await tx.record.create({
      data: { kind, parent_id: parentId, vdb_id: vdb, slug, title, status: 'publish', sort: sortOf(d.sort ?? 0), config: JSON.stringify(config), created_at: t, updated_at: t, published_at: t },
      select: { id: true },
    })
    if (parentId === 0) await tx.record.update({ where: { id: r.id }, data: { vdb_id: r.id } })
    return ok({ id: r.id })
  }))
}

/** 表示名・並び順・設定を変える(名前と種類と場所は変えない)。 */
async function updateNode(id: number, d: { title?: string; sort?: number; config?: any }): Promise<SaveResult> {
  admin('nodes.update')
  const r = await nodeRow(id)
  if (!r) return ng({ id: 'Not found' })
  const e: Record<string, string> = {}
  const title = String(d.title ?? r.title).trim()
  if (title === '' || title.length > 50) e.title = 'The label must be 1–50 characters'
  const config = cleanConfig(r.kind, d.config ?? parseJson(r.config, {}), e)
  if (config.parent_list) {
    const pl = await nodeRow(config.parent_list)
    if (!pl || pl.kind !== 'list' || pl.id === id) e.parent_list = 'Parent list not found'
  }
  if (Object.keys(e).length) return ng(e)
  await c().record.update({ where: { id }, data: { title, sort: sortOf(d.sort ?? r.sort), config: JSON.stringify(config), updated_at: now() } })
  return ok({ id })
}

/** 削除する。中身(下のノード・レコード)があるものは削除できない。 */
async function deleteNode(id: number): Promise<SaveResult> {
  admin('nodes.delete')
  const r = await nodeRow(id)
  if (!r) return ng({ id: 'Not found' })
  if (await c().record.findFirst({ where: { parent_id: id }, select: { id: true } })) {
    return ng({ id: r.kind === 'dir' ? 'A directory that is not empty cannot be deleted' : 'A list that has records cannot be deleted (empty the Trash as well)' })
  }
  const lists = await c().record.findMany({ where: { kind: 'list' }, select: { config: true } })
  if (lists.some((l: any) => parseJson<NodeConfig>(l.config, {}).parent_list === id)) return ng({ id: 'Child lists use this list as their parent' })
  await c().record.delete({ where: { id } })
  return ok()
}

/** このリストを親にしている子のリスト */
async function childLists(listId: number): Promise<NodeDef[]> {
  const rows = await c().record.findMany({ where: { kind: 'list' }, select: NODE_SELECT, orderBy: [{ sort: 'asc' }, { id: 'asc' }] })
  const out: NodeDef[] = []
  for (const r of rows) if (parseJson<NodeConfig>(r.config, {}).parent_list === listId) out.push(toNode(r, await pathOf(r)))
  return out
}

async function listNode(ref: string | number): Promise<NodeDef | null> {
  const n = await getNode(ref)
  return n && (n.kind === 'list' || n.kind === 'scalar') ? n : null
}

// ------------------------------------------------------------------ fields(項目の名前の表)

function toField(r: any): FieldDef {
  return {
    list_id: r.list_id, col: r.col, key: r.key, label: r.label, input: r.input, required: !!r.required,
    options: parseJson(r.options, []), list_show: !!r.list_show, searchable: !!r.searchable, sort: r.sort,
  }
}

async function fieldsList(listId: number): Promise<FieldDef[]> {
  const rows = await c().field.findMany({ where: { list_id: listId }, orderBy: [{ sort: 'asc' }, { col: 'asc' }] })
  return rows.map(toField)
}

async function fieldMap(listId: number): Promise<Record<string, FieldDef>> {
  const m: Record<string, FieldDef> = {}
  for (const f of await fieldsList(listId)) m[f.key] = f
  return m
}

/** 「値:表示名」の行、または {value,label} の配列を選択肢にする。 */
function optionLines(v: unknown): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = []
  if (typeof v === 'string') {
    for (const raw of v.split(/\r\n|\r|\n/)) {
      const line = raw.trim()
      if (line === '') continue
      const i = line.indexOf(':')
      const value = (i < 0 ? line : line.slice(0, i)).trim().slice(0, 100)
      const label = (i < 0 ? value : line.slice(i + 1).trim()).slice(0, 100)
      out.push({ value, label })
    }
  } else if (Array.isArray(v)) {
    for (const o of v) if (o && typeof o === 'object' && o.value !== undefined) out.push({ value: String(o.value).slice(0, 100), label: String(o.label ?? o.value).slice(0, 100) })
  }
  return out.slice(0, 200)
}

/** 項目を追加・変更する。追加のときは空いている汎用カラムを割り当てる。 */
async function fieldSave(listId: number, d: any): Promise<SaveResult> {
  admin('fields.save')
  if (!(await listNode(listId))) return ng({ list: 'List not found' })
  const key = String(d.key ?? '')
  const label = String(d.label ?? '').trim()
  const input = String(d.input ?? 'text') as FieldInput
  const colName = d.col ? String(d.col) : null
  const e: Record<string, string> = {}
  if (!/^[a-z][a-z0-9_]{0,31}$/.test(key) || RESERVED_KEYS.includes(key)) e.key = 'Must start with a lowercase letter and contain only lowercase letters, numbers and _ (up to 32 characters; reserved words are not allowed)'
  if (label === '' || label.length > 50) e.label = 'Must be 1–50 characters'
  if (!INPUTS.includes(input)) e.input = 'Invalid input type'
  const hasOptions = input === 'select' || input === 'radio'
  const options = hasOptions ? optionLines(d.options) : []
  if (hasOptions && options.length === 0) e.options = 'Enter at least one choice (one per line as value:label)'
  const current = colName === null ? null : await c().field.findUnique({ where: { list_id_col: { list_id: listId, col: colName } } })
  if (colName !== null && !current) e.col = 'Field not found'
  const dup = await c().field.findUnique({ where: { list_id_key: { list_id: listId, key } }, select: { col: true } })
  if (dup && dup.col !== colName) e.key = 'This key is already in use'
  if (Object.keys(e).length) return ng(e)
  return guardUnique('key', 'This key is already in use', () => c().$transaction(async (tx: any) => {
    let target = colName
    if (target === null) {
      const used = new Set((await tx.field.findMany({ where: { list_id: listId }, select: { col: true } })).map((f: any) => f.col))
      for (let i = 1; i <= COLS && target === null; i++) if (!used.has(col(i))) target = col(i)
      if (target === null) return ng({ key: `All ${COLS} columns are in use` })
      // 以前ほかの項目で使っていた値が残っていれば消す(別の項目の値として見えないように)
      await tx.record.updateMany({ where: { parent_id: listId }, data: { [target]: null } })
    } else if (current.input !== input) {
      // 入力の種類を変えたら、古い形の値は消す
      await tx.record.updateMany({ where: { parent_id: listId }, data: { [target]: null } })
    }
    const data = {
      key, label, input, required: !!d.required, options: JSON.stringify(options),
      list_show: !!d.list_show, searchable: !!d.searchable, sort: sortOf(d.sort ?? 0),
    }
    if (current) await tx.field.update({ where: { list_id_col: { list_id: listId, col: target } }, data })
    else await tx.field.create({ data: { ...data, list_id: listId, col: target } })
    return ok({ col: target as string })
  }))
}

async function fieldDelete(listId: number, colName: string): Promise<SaveResult> {
  admin('fields.delete')
  if (!/^f[0-9]{3}$/.test(colName)) return ng({ col: 'Field not found' })
  await c().$transaction(async (tx: any) => {
    await tx.field.deleteMany({ where: { list_id: listId, col: colName } })
    await tx.record.updateMany({ where: { parent_id: listId }, data: { [colName]: null } })
  })
  return ok()
}

// ------------------------------------------------------------------ categories(リストごとのツリー)

/** ツリーの順(親の次に子)に並べて返す。 */
async function categoriesList(listId: number): Promise<CategoryDef[]> {
  const rows = await c().category.findMany({ where: { list_id: listId }, orderBy: [{ sort: 'asc' }, { name: 'asc' }] })
  const counts: Record<number, number> = {}
  if (rows.length) {
    const links = await c().recordCategory.findMany({
      where: { category_id: { in: rows.map((r: any) => r.id) }, record: { is: { status: { not: 'trash' } } } },
      select: { category_id: true },
    })
    for (const l of links) counts[l.category_id] = (counts[l.category_id] ?? 0) + 1
  }
  const byParent: Record<number, any[]> = {}
  for (const r of rows) (byParent[r.parent_id] ??= []).push(r)
  const out: CategoryDef[] = []
  const walk = (p: number, depth: number) => {
    if (depth > MAX_DEPTH) return
    for (const r of byParent[p] ?? []) {
      out.push({ ...r, count: counts[r.id] ?? 0 })
      walk(r.id, depth + 1)
    }
  }
  walk(0, 0)
  return out
}

async function categorySave(listId: number, d: any): Promise<SaveResult> {
  admin('categories.save')
  const id = d.id === undefined || d.id === null || d.id === '' ? null : idOf(d.id)
  const name = String(d.name ?? '').trim()
  let slug = String(d.slug ?? '').trim()
  const parent = idOf(d.parent_id ?? 0)
  const e: Record<string, string> = {}
  if (name === '' || name.length > 100) e.name = 'Must be 1–100 characters'
  if (slug === '' && name !== '' && /^[A-Za-z0-9 _-]+$/.test(name)) slug = name.replace(/[ _]+/g, '-').toLowerCase()
  if (slug !== '' && !/^[A-Za-z0-9_-]{1,64}$/.test(slug)) e.slug = 'Use only letters, numbers, - and _ (up to 64 characters)'
  if (!(await listNode(listId))) e.list = 'List not found'
  const cur = id === null ? null : await c().category.findFirst({ where: { id, list_id: listId } })
  if (id !== null && !cur) e.id = 'Category not found'
  let p: any = null
  if (parent !== 0) {
    p = await c().category.findFirst({ where: { id: parent, list_id: listId } })
    if (!p) e.parent_id = 'Parent category not found'
    else if (cur && (parent === id || p.path.startsWith(cur.path))) e.parent_id = 'A category cannot be its own parent or a child of its descendants'
    else if (p.depth >= MAX_DEPTH - 1) e.parent_id = `Up to ${MAX_DEPTH} levels are allowed`
  }
  if (slug !== '') {
    const dup = await c().category.findUnique({ where: { list_id_slug: { list_id: listId, slug } }, select: { id: true } })
    if (dup && dup.id !== id) e.slug = 'This slug is already in use'
  }
  if (Object.keys(e).length) return ng(e)
  return guardUnique('slug', 'This slug is already in use', () => c().$transaction(async (tx: any) => {
    const desc = String(d.description ?? '').trim().slice(0, 1000)
    const sort = sortOf(d.sort ?? 0)
    let cid = id
    if (cid === null) {
      const r = await tx.category.create({ data: { list_id: listId, parent_id: parent, slug: slug || randomSlug(), name, description: desc, sort }, select: { id: true } })
      cid = r.id
      if (slug === '') {
        const auto = await freeSlug(async v => !!(await tx.category.findUnique({ where: { list_id_slug: { list_id: listId, slug: v } }, select: { id: true } })), 'cat-' + cid)
        await tx.category.update({ where: { id: cid }, data: { slug: auto } })
      }
    } else {
      await tx.category.update({ where: { id: cid }, data: { parent_id: parent, slug: slug || cur.slug, name, description: desc, sort } })
    }
    const path = (p ? p.path : '/') + cid + '/'
    const depth = p ? p.depth + 1 : 0
    if (cur && cur.path !== path) {
      // 子孫の path と depth も付け替える
      const subs = await tx.category.findMany({ where: { list_id: listId, path: { startsWith: cur.path }, id: { not: cid } }, select: { id: true, path: true, depth: true } })
      for (const s of subs) await tx.category.update({ where: { id: s.id }, data: { path: path + s.path.slice(cur.path.length), depth: s.depth + depth - cur.depth } })
    }
    await tx.category.update({ where: { id: cid }, data: { path, depth } })
    return ok({ id: cid as number })
  }))
}

/** 削除する。子は 1 つ上の親に付け替える(WordPress と同じ)。 */
async function categoryDelete(listId: number, id: number): Promise<SaveResult> {
  admin('categories.delete')
  const cat = await c().category.findFirst({ where: { id, list_id: listId } })
  if (!cat) return ng({ id: 'Category not found' })
  const kids = await c().category.findMany({ where: { parent_id: id } })
  for (const k of kids) await categorySave(listId, { ...k, parent_id: cat.parent_id })
  await c().category.delete({ where: { id } })
  return ok()
}

// ------------------------------------------------------------------ records(レコード)

/** 汎用カラムの値を TS に返す形にする */
function readValue(f: FieldDef, v: unknown): FieldValue {
  if (v === null || v === undefined) return null
  if (f.input === 'number') {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  if (f.input === 'checkbox') return v === '1' ? 1 : 0
  return String(v)
}

function shape(r: any, fields: Record<string, FieldDef>, cats: { id: number; name: string; slug: string }[]): RecordItem {
  const f: Record<string, FieldValue> = {}
  for (const [key, def] of Object.entries(fields)) f[key] = readValue(def, r[def.col])
  return {
    id: r.id, list_id: r.parent_id, owner_id: r.owner_id ?? null, slug: r.slug, title: r.title, status: r.status, sort: r.sort,
    created_at: r.created_at, updated_at: r.updated_at, published_at: r.published_at ?? null, fields: f, categories: cats,
  }
}

async function categoriesOf(ids: number[]): Promise<Record<number, { id: number; name: string; slug: string }[]>> {
  const out: Record<number, { id: number; name: string; slug: string }[]> = {}
  if (ids.length === 0) return out
  const rows = await c().recordCategory.findMany({
    where: { record_id: { in: ids } },
    select: { record_id: true, category: { select: { id: true, name: true, slug: true, path: true } } },
  })
  rows.sort((a: any, b: any) => (a.category.path < b.category.path ? -1 : a.category.path > b.category.path ? 1 : 0))
  for (const r of rows) (out[r.record_id] ??= []).push({ id: r.category.id, name: r.category.name, slug: r.category.slug })
  return out
}

/** 固定の列か fields に登録した key を、実際の列名にする。それ以外は拒む。 */
function column(key: string, fields: Record<string, FieldDef>): string {
  if (FIXED_COLS.includes(key)) return key
  if (fields[key]) return fields[key].col
  throw new TypeError(`records: unknown field '${key}'`)
}

/** 条件の値を列の型に合わせる(汎用カラムは文字の列) */
function condValue(colName: string, v: unknown): unknown {
  if (v === null || v === undefined) return null
  if (colName === 'id' || colName === 'sort') {
    const n = Number(v)
    if (!Number.isSafeInteger(n)) throw new TypeError(`records: ${colName} must be an integer`)
    return n
  }
  if (typeof v === 'boolean') return v ? '1' : '0'
  return String(v)
}

const OPS: Record<string, string> = { eq: 'equals', ne: 'not', lt: 'lt', le: 'lte', gt: 'gt', ge: 'gte', like: 'contains' }

async function find(o: FindOptions): Promise<FindResult> {
  const list = await listNode(o.list)
  if (!list) throw new TypeError('records.find: unknown list')
  const fields = await fieldMap(list.id)
  const base: any = { parent_id: list.id, kind: 'item' }
  if (o.owner !== undefined) base.owner_id = Number(o.owner)
  const where: any = { ...base }
  const and: any[] = []
  let status = o.status ?? 'all'
  if (!site.isAdmin) status = 'publish'
  if (status === 'all') where.status = { not: 'trash' }
  else if (STATUSES.includes(status as RecordStatus)) where.status = status
  else throw new TypeError('records.find: unknown status')
  const search = String(o.search ?? '').trim()
  if (search !== '') and.push({ OR: [{ title: { contains: search } }, { body_text: { contains: search } }] })
  if (o.category) {
    const cat = await c().category.findFirst({ where: { id: Number(o.category), list_id: list.id }, select: { path: true } })
    and.push({ recordCategories: { some: { category: { is: { path: { startsWith: cat ? cat.path : '/none/' } } } } } })
  }
  for (const [key, cond] of Object.entries(o.where ?? {})) {
    const colName = column(key, fields)
    const conds: Record<string, unknown> = cond !== null && typeof cond === 'object' ? (cond as Record<string, unknown>) : { eq: cond }
    for (const [op, v] of Object.entries(conds)) {
      const pop = OPS[op]
      if (!pop || (v !== null && typeof v === 'object')) throw new TypeError(`records.find: bad condition on ${key}`)
      if (v === null && op !== 'eq' && op !== 'ne') throw new TypeError(`records.find: bad condition on ${key}`)
      and.push({ [colName]: { [pop]: condValue(colName, v) } })
    }
  }
  if (and.length) where.AND = and
  const orderBy: any[] = []
  for (const [key, dir] of Object.entries(o.order ?? {})) orderBy.push({ [column(key, fields)]: String(dir).toLowerCase() === 'asc' ? 'asc' : 'desc' })
  if (orderBy.length === 0) orderBy.push({ published_at: 'desc' }, { updated_at: 'desc' })
  orderBy.push({ id: 'desc' })
  const limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(Number(o.limit ?? 20)) || 20))
  const offset = Math.max(0, Math.floor(Number(o.offset ?? 0)) || 0)
  const total = await c().record.count({ where })
  const rows = await c().record.findMany({ where, orderBy, take: limit, skip: offset })
  const counts = { all: 0, publish: 0, draft: 0, trash: 0 } as Record<'all' | RecordStatus, number>
  if (site.isAdmin) {
    for (const g of await c().record.groupBy({ by: ['status'], where: base, _count: { _all: true } })) {
      counts[g.status as RecordStatus] = g._count._all
      if (g.status !== 'trash') counts.all += g._count._all
    }
  } else {
    counts.all = counts.publish = total
  }
  const cats = await categoriesOf(rows.map((r: any) => r.id))
  return { items: rows.map((r: any) => shape(r, fields, cats[r.id] ?? [])), total, counts }
}

async function get(id: number): Promise<RecordFull | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null
  const r = await c().record.findUnique({ where: { id } })
  if (!r || r.kind !== 'item') return null
  if (!site.isAdmin && r.status !== 'publish') return null
  const out: RecordFull = { ...shape(r, await fieldMap(r.parent_id), (await categoriesOf([id]))[id] ?? []), body: parseJson<Block[]>(r.body, []) }
  if (site.isAdmin) {
    // 公開中のレコードに、反映していない下書きの版があるか
    const last = await c().revision.findFirst({ where: { record_id: id, kind: { not: 'draft' } }, orderBy: { id: 'desc' }, select: { id: true } })
    out.pendingDraft = await c().revision.findFirst({ where: { record_id: id, kind: 'draft', id: { gt: last ? last.id : 0 } }, orderBy: { id: 'desc' }, select: { id: true, created_at: true } })
    out.revisionCount = await c().revision.count({ where: { record_id: id } })
  }
  return out
}

/** スカラの 1 件だけのレコード(無ければ null。管理画面で保存すると作られる) */
async function scalar(ref: string | number): Promise<RecordFull | null> {
  const n = await getNode(ref)
  if (!n || n.kind !== 'scalar') return null
  const r = await c().record.findFirst({ where: { parent_id: n.id, kind: 'item' }, select: { id: true } })
  return r ? get(r.id) : null
}

/** 項目の値をそろえる。@return [保存する値, エラー] */
function fieldValue(f: FieldDef, v: unknown): [string | null, string | null] {
  if (v !== null && typeof v === 'object') return [null, 'Invalid value']
  const s = typeof v === 'string' ? v.trim() : v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? '1' : '') : String(v)
  const empty = s === '' || (f.input === 'checkbox' && s !== '1')
  if (f.required && empty) return [null, 'This field is required']
  switch (f.input) {
    case 'checkbox':
      return [s === '1' ? '1' : '0', null]
    case 'number':
      if (s === '') return [null, null]
      if (!/^-?\d{1,15}(\.\d{1,6})?$/.test(s)) return [null, 'Enter a number']
      return [String(Number(s)), null]
    case 'date': {
      if (s === '') return [null, null]
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
      const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null
      return d && d.getFullYear() === Number(m![1]) && d.getMonth() === Number(m![2]) - 1 && d.getDate() === Number(m![3]) ? [s, null] : [null, 'Enter a date (YYYY-MM-DD)']
    }
    case 'select':
    case 'radio':
      if (s === '') return [null, null]
      return f.options.some(o => o.value === s) ? [s, null] : [null, 'Not one of the choices']
    case 'image':
      if (s === '') return [null, null]
      return imageUrl(s) !== null ? [s, null] : [null, 'Enter an image URL (http, https or a path on this site)']
    case 'html': {
      if (s.length > 1048576) return [null, 'Too long']
      const h = HTML.clean(s)
      return [h === '' ? null : h, null]
    }
    case 'textarea':
      return s.length > 65535 ? [null, 'Must be 65535 characters or fewer'] : [s === '' ? null : s.replace(/\r\n/g, '\n'), null]
    default:
      return s.length > 1000 ? [null, 'Must be 1000 characters or fewer'] : [s === '' ? null : s, null]
  }
}

/** 'YYYY-MM-DD HH:MM(:SS)' か 'YYYY-MM-DDTHH:MM' を 'YYYY-MM-DD HH:MM:SS' にする(正しくなければ null) */
function dateTime(v: string): string | null {
  let s = v.replace('T', ' ')
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(s)) s += ':00'
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(s)
  if (!m) return null
  const [y, mo, d, h, mi, se] = m.slice(1).map(Number)
  const dt = new Date(y, mo - 1, d, h, mi, se)
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d && dt.getHours() === h && dt.getMinutes() === mi && dt.getSeconds() === se ? s : null
}

/** 入力をそろえて検査する(保存はしない)。プレビューと保存の両方で使う。 */
async function normalize(d: RecordInput): Promise<{ ok: boolean; errors: Record<string, string>; data: Normalized }> {
  const e: Record<string, string> = {}
  const list = await listNode(Number(d.list_id))
  const empty: Normalized = { list_id: 0, owner_id: null, title: '', slug: '', status: 'draft', published_at: null, body: [], body_text: '', fields: {}, categories: [] }
  if (!list) return { ok: false, errors: { list: 'List not found' }, data: empty }
  const title = String(d.title ?? '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim()
  if (title.length > 200) e.title = 'The title must be 200 characters or fewer'
  const slug = String(d.slug ?? '').trim()
  if (slug !== '' && !ITEM_SLUG.test(slug)) e.slug = 'The slug may contain only letters, numbers, - and _ (up to 64 characters)'
  const status = d.status === 'publish' ? 'publish' : d.status === 'draft' || d.status === undefined ? 'draft' : null
  if (status === null) e.status = 'Invalid status'
  let pub: string | null = null
  const rawPub = String(d.published_at ?? '').trim()
  if (rawPub !== '') {
    pub = dateTime(rawPub)
    if (pub === null) e.published_at = 'Invalid publish date'
  }
  // 本文: ブロックの配列。いまは classic だけ。HTML はサニタイズする
  const blocks: Block[] = []
  let bodyText = ''
  if (list.config.has_body !== false) {
    let body: unknown = d.body ?? []
    if (typeof body === 'string') body = [{ type: 'classic', html: body }]
    if (!Array.isArray(body)) {
      e.body = 'Invalid content'
      body = []
    }
    for (const b of (body as any[]).slice(0, 1000)) {
      if (!b || typeof b !== 'object' || b.type !== 'classic') {
        e.body = 'The content has an unsupported block'
        continue
      }
      const raw = String(b.html ?? '')
      if (raw.length > 1048576) {
        e.body = 'The content is too long'
        continue
      }
      const h = HTML.clean(raw)
      blocks.push({ type: 'classic', html: h })
      bodyText += HTML.text(h) + '\n'
    }
  }
  // 汎用カラム
  const values: Record<string, string | null> = {}
  const inFields: Record<string, unknown> = d.fields && typeof d.fields === 'object' ? d.fields : {}
  for (const f of await fieldsList(list.id)) {
    const [v, err] = fieldValue(f, inFields[f.key])
    if (err !== null) e['fields.' + f.key] = err
    values[f.key] = v
  }
  // カテゴリー
  const cats = [...new Set((Array.isArray(d.categories) ? d.categories : []).filter(x => typeof x === 'number' || /^[0-9]{1,15}$/.test(String(x))).map(Number))]
  if (cats.length) {
    const found = await c().category.count({ where: { list_id: list.id, id: { in: cats } } })
    if (found !== cats.length) e.categories = 'Includes a category that does not exist'
  }
  // 子のリストのレコード: 親のレコード
  let owner: number | null = null
  if (list.config.parent_list) {
    owner = idOf(d.owner_id ?? 0) || null
    const o = owner ? await c().record.findUnique({ where: { id: owner }, select: { parent_id: true, kind: true } }) : null
    if (!o || o.kind !== 'item' || o.parent_id !== list.config.parent_list) e.owner_id = 'Parent record not found'
  }
  return {
    ok: Object.keys(e).length === 0, errors: e,
    data: { list_id: list.id, owner_id: owner, title, slug, status: status ?? 'draft', published_at: pub, body: blocks, body_text: bodyText.trim(), fields: values, categories: cats },
  }
}

async function addRevision(tx: any, id: number, kind: string, data: Normalized): Promise<number> {
  const { body_text, ...rest } = data
  const r = await tx.revision.create({ data: { record_id: id, kind, data: JSON.stringify(rest), created_at: now(), created_by: auth.user()?.id ?? null }, select: { id: true } })
  return r.id
}

/** 保存する。asDraft が真で、公開中のレコードなら、レコードは変えずに下書きの版だけ残す。 */
async function save(d: RecordInput): Promise<SaveResult> {
  admin('records.save')
  const id = d.id === undefined || d.id === null || (d.id as unknown) === '' ? null : idOf(d.id)
  const cur = id === null || id === 0 ? null : await c().record.findUnique({ where: { id } })
  if (id !== null && (!cur || cur.kind !== 'item' || cur.parent_id !== Number(d.list_id))) return ng({ id: 'Record not found' })
  if (cur && cur.status === 'trash') return ng({ id: 'You cannot edit a record in the Trash' })
  const list = await listNode(Number(d.list_id))
  if (list && list.kind === 'scalar' && !cur && (await c().record.findFirst({ where: { parent_id: list.id, kind: 'item' }, select: { id: true } }))) {
    return ng({ list: 'A scalar holds only one record' })
  }
  const n = await normalize(id !== null && cur ? { ...d, owner_id: d.owner_id ?? cur.owner_id } : d)
  if (!n.ok) return ng(n.errors)
  const x = n.data
  if (x.slug !== '') {
    const dup = await c().record.findUnique({ where: { parent_id_slug: { parent_id: x.list_id, slug: x.slug } }, select: { id: true } })
    if (dup && dup.id !== id) return ng({ slug: 'This slug is already in use' })
  }
  const asDraft = !!d.asDraft && cur !== null && cur.status === 'publish'
  const fields = await fieldMap(x.list_id)
  return guardUnique('slug', 'This slug is already in use', () => c().$transaction(async (tx: any) => {
    const t = now()
    if (asDraft) {
      const rev = await addRevision(tx, id as number, 'draft', { ...x, slug: x.slug || cur.slug })
      return ok({ id: id as number, revision: rev })
    }
    const data: any = {
      title: x.title, body: JSON.stringify(x.body), body_text: x.body_text, status: x.status, updated_at: t,
      published_at: x.status === 'publish' ? x.published_at ?? cur?.published_at ?? t : x.published_at,
      owner_id: x.owner_id,
    }
    for (const [key, v] of Object.entries(x.fields)) data[fields[key].col] = v
    let rid = id
    if (rid === null) {
      const r = await tx.record.create({
        data: { ...data, kind: 'item', parent_id: x.list_id, vdb_id: (await nodeRow(x.list_id)).vdb_id, slug: x.slug || randomSlug(), created_at: t },
        select: { id: true },
      })
      rid = r.id
      if (x.slug === '') {
        // 自動の slug は id。手で付けた同じ値の slug が先にあれば id-2 などにする
        x.slug = await freeSlug(async v => !!(await tx.record.findUnique({ where: { parent_id_slug: { parent_id: x.list_id, slug: v } }, select: { id: true } })), String(rid))
        await tx.record.update({ where: { id: rid }, data: { slug: x.slug } })
      }
    } else {
      if (x.slug !== '') data.slug = x.slug
      else x.slug = cur.slug
      await tx.record.update({ where: { id: rid }, data })
    }
    await tx.recordCategory.deleteMany({ where: { record_id: rid } })
    if (x.categories.length) await tx.recordCategory.createMany({ data: x.categories.map(cid => ({ record_id: rid, category_id: cid })) })
    x.published_at = data.published_at
    const rev = await addRevision(tx, rid as number, x.status === 'publish' ? 'published' : 'saved', x)
    return ok({ id: rid as number, revision: rev })
  }))
}

function idList(ids: unknown): number[] {
  return (Array.isArray(ids) ? ids : []).map(Number).filter(n => Number.isSafeInteger(n) && n > 0)
}

/** ゴミ箱へ移す・戻す(戻すと下書きになる。WordPress と同じ)。 */
async function setStatus(ids: number[], status: 'trash' | 'draft'): Promise<number> {
  admin('records.' + (status === 'trash' ? 'trash' : 'untrash'))
  const list = idList(ids)
  if (list.length === 0) return 0
  const r = await c().record.updateMany({
    where: { id: { in: list }, kind: 'item', status: status === 'trash' ? { not: 'trash' } : 'trash' },
    data: { status, updated_at: now() },
  })
  return r.count
}

/** 完全に削除する。ゴミ箱の中のものだけ。版とカテゴリーの対応も消える。子のリストのレコードがあるものは消さない。 */
async function remove(ids: number[]): Promise<number> {
  admin('records.delete')
  const list = idList(ids)
  if (list.length === 0) return 0
  const owners = new Set((await c().record.findMany({ where: { owner_id: { in: list } }, select: { owner_id: true } })).map((r: any) => r.owner_id))
  const r = await c().record.deleteMany({ where: { id: { in: list.filter(i => !owners.has(i)) }, kind: 'item', status: 'trash' } })
  return r.count
}

async function revisionsList(recordId: number): Promise<Revision[]> {
  admin('revisions.list')
  return c().revision.findMany({ where: { record_id: recordId }, orderBy: { id: 'desc' }, take: 100, select: { id: true, record_id: true, kind: true, created_at: true } })
}

async function revisionGet(id: number): Promise<RevisionFull | null> {
  admin('revisions.get')
  const r = await c().revision.findUnique({ where: { id } })
  if (!r) return null
  return { ...r, data: parseJson<Normalized>(r.data, {} as Normalized) }
}

/** 版の内容でレコードを上書きする(新しい版として残る)。状態は今のまま。 */
async function restore(revisionId: number): Promise<SaveResult> {
  admin('revisions.restore')
  const rev = await revisionGet(revisionId)
  const cur = rev ? await c().record.findUnique({ where: { id: rev.record_id }, select: { status: true, parent_id: true } }) : null
  if (!rev || !cur) return ng({ revision: 'Revision not found' })
  const d = rev.data
  return save({
    id: rev.record_id, list_id: cur.parent_id, owner_id: d.owner_id, title: d.title, slug: d.slug, status: cur.status === 'publish' ? 'publish' : 'draft',
    published_at: d.published_at, body: d.body, fields: d.fields ?? {}, categories: d.categories ?? [],
  })
}

/** ダッシュボード用 */
async function recent(limit = 5): Promise<{ id: number; list_id: number; title: string; status: RecordStatus; updated_at: string }[]> {
  admin('recent')
  const rows = await c().record.findMany({
    where: { kind: 'item', status: { not: 'trash' } },
    orderBy: [{ updated_at: 'desc' }, { id: 'desc' }],
    take: Math.max(1, Math.min(50, Math.floor(limit) || 5)),
    select: { id: true, parent_id: true, title: true, status: true, updated_at: true },
  })
  return rows.map((r: any) => ({ id: r.id, list_id: r.parent_id, title: r.title, status: r.status, updated_at: r.updated_at }))
}

/** リスト・スカラごとの件数(ゴミ箱以外) */
async function countsByList(): Promise<Record<number, number>> {
  const out: Record<number, number> = {}
  for (const g of await c().record.groupBy({ by: ['parent_id'], where: { kind: 'item', status: site.isAdmin ? { not: 'trash' } : 'publish' }, _count: { _all: true } })) out[g.parent_id] = g._count._all
  return out
}

/** 空の DB に、最初からある仮想データベース(articles・pages)を作る。作ったら true */
async function init(): Promise<boolean> {
  admin('init')
  if (await c().record.findFirst({ where: { parent_id: 0 }, select: { id: true } })) return false
  for (const [slug, dirTitle, listTitle] of [['articles', 'Posts', 'Posts'], ['pages', 'Pages', 'Pages']]) {
    const dir = await createNode({ kind: 'dir', slug, title: dirTitle, sort: slug === 'articles' ? 1 : 2 })
    await createNode({ parent_id: dir.id, kind: 'list', slug, title: listTitle, config: { has_body: true } })
  }
  return true
}

// ------------------------------------------------------------------ ユーザー(#20。テスト版は管理者 1 人。複数ユーザーと権限は #31)

/** 最初のユーザー(検証用の設定のときだけ、ユーザーが 1 人もいなければ作る。TK 指示 2026-12-03「いまは admin / admin でよい」) */
export const DEFAULT_LOGIN = 'admin'
const DEFAULT_PASSWORD = 'admin'
const LOGIN_RE = /^[A-Za-z0-9_.@-]{1,64}$/

export interface UserDef { id: number; login: string; display_name: string; created_at: string }

const userDef = (u: any): UserDef => ({ id: u.id, login: u.login, display_name: u.display_name, created_at: u.created_at })

/** ログインの画面だけ: ログイン名からユーザー(ハッシュ付き)を引く。無ければ null */
async function userForLogin(login: string): Promise<{ id: number; login: string; name: string; hash: string } | null> {
  if (!site.isLoginPage) throw new Error('db: users.forLogin is only allowed on the login page')
  if (!LOGIN_RE.test(login)) return null
  const u = await c().user.findUnique({ where: { login } })
  return u ? { id: u.id, login: u.login, name: u.display_name || u.login, hash: u.password_hash } : null
}

/** ログインの画面だけ: 検証用の設定で、ユーザーが 1 人もいなければ admin / admin を作る。作ったら true */
async function ensureDefaultUser(): Promise<boolean> {
  if (!site.isLoginPage) throw new Error('db: users.ensureDefault is only allowed on the login page')
  if (!site.isDebug) return false
  if ((await c().user.count()) > 0) return false
  await c().user.create({ data: { login: DEFAULT_LOGIN, password_hash: auth.hash(DEFAULT_PASSWORD), display_name: 'Administrator', created_at: now() } })
  return true
}

async function usersCount(): Promise<number> {
  admin('users.count')
  return c().user.count()
}

/** ユーザーを作る(インストーラー #28 から使う)。ログイン名は英数字と _.@-、パスワードは passwordError の決まり */
async function userCreate(d: { login: string; password: string; display_name?: string }): Promise<SaveResult> {
  admin('users.create')
  const login = String(d.login ?? '').trim()
  const e: Record<string, string> = {}
  if (!LOGIN_RE.test(login)) e.login = 'Use 1–64 letters, numbers and _ . @ -'
  else if (await c().user.findUnique({ where: { login }, select: { id: true } })) e.login = 'This user name is already in use'
  const pe = passwordError(String(d.password ?? ''), login)
  if (pe) e.password = pe
  if (Object.keys(e).length) return ng(e)
  return guardUnique('login', 'This user name is already in use', async () => {
    const u = await c().user.create({ data: { login, password_hash: auth.hash(String(d.password)), display_name: String(d.display_name ?? '').trim().slice(0, 50), created_at: now() }, select: { id: true } })
    return ok({ id: u.id })
  })
}

async function usersList(): Promise<UserDef[]> {
  admin('users.list')
  return (await c().user.findMany({ orderBy: { id: 'asc' } })).map(userDef)
}

async function userGet(id: number): Promise<UserDef | null> {
  admin('users.get')
  const u = await c().user.findUnique({ where: { id } })
  return u ? userDef(u) : null
}

/** 初期のパスワードのままか(ダッシュボードで変更を促す) */
async function usesDefaultPassword(id: number): Promise<boolean> {
  admin('users.usesDefaultPassword')
  const u = await c().user.findUnique({ where: { id }, select: { password_hash: true } })
  return !!u && auth.verify(DEFAULT_PASSWORD, u.password_hash)
}

/** パスワードの決まり: 8〜72 バイト(bcrypt は 72 バイトより後ろを見ない)、初期のパスワードとログイン名は不可 */
function passwordError(pw: string, login: string): string | null {
  const bytes = encodeURIComponent(pw).replace(/%[0-9A-F]{2}/g, 'x').length
  if (bytes < 8) return 'Must be at least 8 characters'
  if (bytes > 72) return 'Must be 72 bytes or fewer'
  if (pw === DEFAULT_PASSWORD || pw.toLowerCase() === login.toLowerCase()) return 'Choose a password that is not the same as the user name'
  return null
}

/**
 * 自分のプロフィールを変える(ほかのユーザーは変えられない)。パスワードを変えるときは今のパスワードが要る。
 * パスワードを変えたら、セッション ID を作り直す。
 */
async function userUpdateSelf(d: { display_name: string; current?: string; password?: string; confirm?: string }): Promise<SaveResult> {
  admin('users.updateSelf')
  const me = auth.user()
  if (!me) return ng({ user: 'Not logged in' })
  const u = await c().user.findUnique({ where: { id: me.id } })
  if (!u) return ng({ user: 'User not found' })
  const e: Record<string, string> = {}
  const name = String(d.display_name ?? '').trim()
  if (name.length > 50) e.display_name = 'Must be 50 characters or fewer'
  const pw = String(d.password ?? '')
  const data: Record<string, string> = { display_name: name }
  if (pw !== '') {
    // 保存できるパスワードは 72 バイトまで。長すぎる値は照合に渡さない(auth は 1024 バイトを超えると TypeError で 500 になる)
    const cur = String(d.current ?? '')
    if (cur.length > 256 || !auth.verify(cur, u.password_hash)) e.current = 'The current password is not correct'
    const pe = passwordError(pw, u.login)
    if (pe) e.password = pe
    else if (pw !== String(d.confirm ?? '')) e.confirm = 'The passwords do not match'
    if (!e.current && !e.password && !e.confirm) data.password_hash = auth.hash(pw)
  }
  if (Object.keys(e).length) return ng(e)
  await c().user.update({ where: { id: u.id }, data })
  auth.refresh(u.login, name || u.login, pw !== '')
  return ok({ id: u.id })
}

// ------------------------------------------------------------------ 設定(options)

/** 設定の値(JSON)。無ければ fallback */
async function optionGet<T>(key: string, fallback: T): Promise<T> {
  admin('options.get')
  const r = await c().option.findUnique({ where: { key } })
  return r ? parseJson<T>(r.value, fallback) : fallback
}

async function optionSet(key: string, value: unknown): Promise<void> {
  admin('options.set')
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(key)) throw new Error('db: invalid option key')
  const v = JSON.stringify(value)
  await c().option.upsert({ where: { key }, create: { key, value: v }, update: { value: v } })
}

// ------------------------------------------------------------------ AI(MCP)の入口の鍵

export interface ApiKeyDef { id: number; user_id: number; user_login: string; name: string; prefix: string; created_at: string; last_used_at: string | null; last_ip: string }

/** MCP の入口だけ: 鍵の先頭から、照合する行を引く(ハッシュとユーザー付き)。無ければ null */
async function apiKeyForPrefix(prefix: string): Promise<{ id: number; user_id: number; login: string; name: string; hash: string } | null> {
  if (!site.isMcp) throw new Error('db: apiKeys.forPrefix is only allowed in the MCP endpoint')
  if (!/^[0-9a-f]{12}$/.test(prefix)) return null
  const k = await c().apiKey.findUnique({ where: { prefix }, include: { user: true } })
  return k ? { id: k.id, user_id: k.user_id, login: k.user.login, name: k.user.display_name || k.user.login, hash: k.hash } : null
}

async function apiKeysList(): Promise<ApiKeyDef[]> {
  admin('apiKeys.list')
  const rows = await c().apiKey.findMany({ orderBy: { id: 'asc' }, include: { user: { select: { login: true } } } })
  return rows.map((k: any) => ({ id: k.id, user_id: k.user_id, user_login: k.user.login, name: k.name, prefix: k.prefix, created_at: k.created_at, last_used_at: k.last_used_at ?? null, last_ip: k.last_ip }))
}

/** 鍵を作る(ログイン中のユーザーの鍵)。token は作ったこの時だけ返す(DB にはハッシュだけ) */
async function apiKeyCreate(name: string): Promise<SaveResult & { token?: string }> {
  admin('apiKeys.create')
  const me = auth.user()
  if (!me) return ng({ user: 'Not logged in' })
  const n = String(name ?? '').trim()
  if (n === '' || n.length > 50) return ng({ name: 'Must be 1–50 characters' })
  const k = mcp.newKey()
  const r = await c().apiKey.create({ data: { user_id: me.id, name: n, prefix: k.prefix, hash: k.hash, created_at: now() }, select: { id: true } })
  return { ...ok({ id: r.id }), token: k.token }
}

/** 鍵を取り消す(行を消す。その鍵はすぐ使えなくなる) */
async function apiKeyRevoke(id: number): Promise<boolean> {
  admin('apiKeys.revoke')
  if (!Number.isSafeInteger(id) || id <= 0) return false // フォームの id が数字でない(NaN など)ときは「見つからない」
  return (await c().apiKey.deleteMany({ where: { id } })).count > 0
}

/** 使った日時と IP を残す(1 分に 1 回まで書く) */
async function apiKeyTouch(id: number, ip: string): Promise<void> {
  admin('apiKeys.touch')
  const t = now()
  const k = await c().apiKey.findUnique({ where: { id }, select: { last_used_at: true, last_ip: true } })
  if (k && k.last_ip === ip && k.last_used_at && k.last_used_at.slice(0, 16) === t.slice(0, 16)) return
  await c().apiKey.update({ where: { id }, data: { last_used_at: t, last_ip: ip.slice(0, 64) } })
}

// ------------------------------------------------------------------ claude.ai のコネクター用の一時的な入口(OAuth)

/** 一時的な入口が開いている時間(秒)。TK 決定 2026-12-03: 1 時間で無効 */
export const CONNECTOR_TTL = 3600
/** 認可コードの有効な時間(秒) */
const CODE_TTL = 120

const unixNow = (): number => Math.floor(Date.now() / 1000)

export interface ConnectorDef { id: number; user_id: number; user_login: string; name: string; expires_at: number; connected: boolean; sessions: number; created_at: string; last_used_at: string | null; last_ip: string }
/** 照合に使う行(ハッシュ付き)。入口と同意の画面だけが使う */
export interface ConnectorRow { id: number; user_id: number; login: string; name: string; path_id: string; client_id: string; secret_hash: string; expires_at: number; code_hash: string; code_challenge: string; code_redirect: string; code_expires: number; token_hash: string }

function connectorRow(k: any): ConnectorRow {
  return { id: k.id, user_id: k.user_id, login: k.user.login, name: k.user.display_name || k.user.login, path_id: k.path_id, client_id: k.client_id, secret_hash: k.secret_hash, expires_at: k.expires_at, code_hash: k.code_hash, code_challenge: k.code_challenge, code_redirect: k.code_redirect, code_expires: k.code_expires, token_hash: k.token_hash }
}

/** 期限の切れた行を消す(1 時間で無効。残しておく理由が無い) */
async function connectorsPurge(): Promise<void> {
  await c().connector.deleteMany({ where: { expires_at: { lte: unixNow() } } })
}

/** 発行する(ログイン中のユーザーとして動く)。URL・client ID・secret は、この時だけ返す(secret は DB にはハッシュだけ) */
async function connectorCreate(name: string): Promise<SaveResult & { url?: string; clientId?: string; clientSecret?: string; expiresAt?: number }> {
  admin('connectors.create')
  const me = auth.user()
  if (!me) return ng({ user: 'Not logged in' })
  if (!/^https:\/\//.test(site.url)) return ng({ site_url: 'Set site_url in config.php to the https:// address of this site first' })
  const n = String(name ?? '').trim() || 'claude.ai'
  if (n.length > 50) return ng({ name: 'Must be 50 characters or fewer' })
  await connectorsPurge()
  const pathId = mcp.randomHex(16)
  const clientId = `spc_${mcp.randomHex(12)}`
  const secret = `sps_${mcp.randomHex(24)}`
  const expiresAt = unixNow() + CONNECTOR_TTL
  const r = await c().connector.create({ data: { user_id: me.id, name: n, path_id: pathId, client_id: clientId, secret_hash: mcp.sha256(secret), expires_at: expiresAt, created_at: now() }, select: { id: true } })
  return { ...ok({ id: r.id }), url: connectorUrl(pathId), clientId, clientSecret: secret, expiresAt }
}

/** 一時的な入口の URL(MCP のサーバーの URL で、OAuth の issuer も同じ) */
export function connectorUrl(pathId: string): string {
  return `${site.url}${site.adminBase}/mcp/c/${pathId}`
}

async function connectorsList(): Promise<ConnectorDef[]> {
  admin('connectors.list')
  await connectorsPurge()
  const rows = await c().connector.findMany({ orderBy: { id: 'asc' }, include: { user: { select: { login: true } } } })
  const counts = new Map<number, number>()
  for (const k of rows) counts.set(k.id, await c().mcpSession.count({ where: { connector_id: k.id } }))
  return rows.map((k: any) => ({ id: k.id, user_id: k.user_id, user_login: k.user.login, name: k.name, expires_at: k.expires_at, connected: k.token_hash !== '', sessions: counts.get(k.id) ?? 0, created_at: k.created_at, last_used_at: k.last_used_at ?? null, last_ip: k.last_ip }))
}

/** 閉じる(行を消す。その URL と鍵はすぐ使えなくなる) */
async function connectorRevoke(id: number): Promise<boolean> {
  admin('connectors.revoke')
  if (!Number.isSafeInteger(id) || id <= 0) return false // フォームの id が数字でない(NaN など)ときは「見つからない」
  return (await c().connector.deleteMany({ where: { id } })).count > 0
}

/** 入口だけ: URL の ID から、期限内の行を引く */
async function connectorForPath(pathId: string): Promise<ConnectorRow | null> {
  if (!site.isMcp) throw new Error('db: connectors.forPath is only allowed in the MCP endpoint')
  if (!/^[0-9a-f]{32}$/.test(pathId)) return null
  const k = await c().connector.findUnique({ where: { path_id: pathId }, include: { user: true } })
  return k && k.expires_at > unixNow() ? connectorRow(k) : null
}

/** 同意の画面だけ: client ID から、期限内でまだ鍵を渡していない行を引く */
async function connectorForClient(clientId: string): Promise<ConnectorRow | null> {
  admin('connectors.forClient')
  if (!/^spc_[0-9a-f]{24}$/.test(clientId)) return null
  const k = await c().connector.findUnique({ where: { client_id: clientId }, include: { user: true } })
  return k && k.expires_at > unixNow() && k.token_hash === '' ? connectorRow(k) : null
}

/** 同意の画面だけ: 認可コード(のハッシュ)を残す。発行した本人だけ。まだ鍵を渡していないときだけ */
async function connectorSetCode(id: number, codeHash: string, challenge: string, redirectUri: string): Promise<boolean> {
  admin('connectors.setCode')
  const me = auth.user()
  if (!me) return false
  const r = await c().connector.updateMany({
    where: { id, user_id: me.id, token_hash: '', expires_at: { gt: unixNow() } },
    data: { code_hash: codeHash, code_challenge: challenge, code_redirect: redirectUri, code_expires: unixNow() + CODE_TTL },
  })
  return r.count === 1
}

/** 入口だけ: 認可コードを消す(使ったとき・間違えたとき。コードは 1 回だけ) */
async function connectorClearCode(id: number): Promise<void> {
  if (!site.isMcp) throw new Error('db: connectors.clearCode is only allowed in the MCP endpoint')
  await c().connector.updateMany({ where: { id }, data: { code_hash: '', code_challenge: '', code_redirect: '', code_expires: 0 } })
}

/** 入口だけ: 鍵(のハッシュ)を残す。1 回だけ(すでに渡していれば false) */
async function connectorSetToken(id: number, tokenHash: string): Promise<boolean> {
  if (!site.isMcp) throw new Error('db: connectors.setToken is only allowed in the MCP endpoint')
  const r = await c().connector.updateMany({
    where: { id, token_hash: '', expires_at: { gt: unixNow() } },
    data: { token_hash: tokenHash, code_hash: '', code_challenge: '', code_redirect: '', code_expires: 0 },
  })
  return r.count === 1
}

/** 使った日時と IP を残す(1 分に 1 回まで書く) */
async function connectorTouch(id: number, ip: string): Promise<void> {
  admin('connectors.touch')
  const t = now()
  const k = await c().connector.findUnique({ where: { id }, select: { last_used_at: true, last_ip: true } })
  if (k && k.last_ip === ip && k.last_used_at && k.last_used_at.slice(0, 16) === t.slice(0, 16)) return
  await c().connector.updateMany({ where: { id }, data: { last_used_at: t, last_ip: ip.slice(0, 64) } })
}

/** 1 つの入口の中で持てる MCP の接続の数(超えたら古いものから消す) */
const MAX_SESSIONS = 20

/** 入口の中に MCP の接続を作る(initialize のとき)。ID は返すこの時だけ(DB にはハッシュだけ) */
async function mcpSessionCreate(connectorId: number): Promise<string> {
  admin('mcpSessions.create')
  const sid = mcp.randomHex(24)
  const t = now()
  await c().mcpSession.create({ data: { connector_id: connectorId, sid_hash: mcp.sha256(sid), created_at: t, last_used_at: t } })
  const old = await c().mcpSession.findMany({ where: { connector_id: connectorId }, orderBy: { id: 'desc' }, skip: MAX_SESSIONS, select: { id: true } })
  if (old.length) await c().mcpSession.deleteMany({ where: { id: { in: old.map((o: any) => o.id) } } })
  return sid
}

/** その入口の接続か(違う入口の接続 ID は通さない)。通れば使った時刻を残す */
async function mcpSessionValid(connectorId: number, sid: string): Promise<boolean> {
  admin('mcpSessions.valid')
  if (!/^[0-9a-f]{48}$/.test(sid)) return false
  const r = await c().mcpSession.updateMany({ where: { connector_id: connectorId, sid_hash: mcp.sha256(sid) }, data: { last_used_at: now() } })
  return r.count === 1
}

/** 接続を閉じる(DELETE)。消えたら true */
async function mcpSessionDelete(connectorId: number, sid: string): Promise<boolean> {
  admin('mcpSessions.delete')
  if (!/^[0-9a-f]{48}$/.test(sid)) return false
  return (await c().mcpSession.deleteMany({ where: { connector_id: connectorId, sid_hash: mcp.sha256(sid) } })).count === 1
}

export const db = {
  init,
  users: { forLogin: userForLogin, ensureDefault: ensureDefaultUser, count: usersCount, create: userCreate, list: usersList, get: userGet, usesDefaultPassword, updateSelf: userUpdateSelf },
  nodes: { get: getNode, children, ancestors, vdbs, create: createNode, update: updateNode, delete: deleteNode, childLists, counts: countsByList },
  fields: { list: fieldsList, save: fieldSave, delete: fieldDelete },
  categories: { list: categoriesList, save: categorySave, delete: categoryDelete },
  records: { find, get, save, normalize, trash: (ids: number[]) => setStatus(ids, 'trash'), untrash: (ids: number[]) => setStatus(ids, 'draft'), delete: remove },
  scalar,
  revisions: { list: revisionsList, get: revisionGet, restore },
  recent,
  options: { get: optionGet, set: optionSet },
  apiKeys: { forPrefix: apiKeyForPrefix, list: apiKeysList, create: apiKeyCreate, revoke: apiKeyRevoke, touch: apiKeyTouch },
  connectors: {
    create: connectorCreate, list: connectorsList, revoke: connectorRevoke, url: connectorUrl, forPath: connectorForPath, forClient: connectorForClient,
    setCode: connectorSetCode, clearCode: connectorClearCode, setToken: connectorSetToken, touch: connectorTouch,
  },
  mcpSessions: { create: mcpSessionCreate, valid: mcpSessionValid, delete: mcpSessionDelete },
}
