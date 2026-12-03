/**
 * AI(MCP)の入口: <管理画面のパス>/mcp。index.php が鍵の取り出しと応答の送信をして、ここの handle() を呼ぶ。
 *
 * - MCP の Streamable HTTP のうち、状態を持たない JSON の応答だけ(1 回の POST に JSON で 1 回答える)。
 *   常駐のプロセスも長い接続も要らないので、レンタルサーバーの PHP のまま動く。セッション ID(Mcp-Session-Id)は使わない。
 * - 鍵は管理画面の AI Access で作る。DB にはハッシュだけ。照合は PHP(Auth::attemptKey)、失敗は IP ごとに数えて止める。
 * - 道具(tools)は DB の層(lib/db)を呼ぶだけ。サニタイズ・入力の検査・版(revisions)は管理画面と同じに効く。
 * - できることは AI Access のルールで決まる(lib/mcp/rules.ts)。許していない道具は一覧に出さず、呼んでも拒む。
 */
import { mcp, site, uploads } from 'sitepress'
import { db, connectorUrl } from '../lib/db/index.ts'
import { getRules, type McpRules } from '../lib/mcp/rules.ts'
import type { FieldValue, NodeDef, RecordFull, RecordItem } from '../lib/db/types.ts'

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const SERVER_INFO = { name: 'sitepress', version: '0.1.0' }

interface Reply { status: number; body: string; retryAfter?: number; wwwAuthenticate?: string; allow?: string; sessionId?: string; unknown?: boolean }

const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })

export async function handle(): Promise<Reply> {
  // ---- 鍵の照合(通ると site.isAdmin が真になり、auth.user() は鍵のユーザーになる)
  const cid = mcp.connector()
  let connId = 0
  if (cid !== null) {
    // claude.ai のコネクター用の一時的な入口(OAuth で渡した鍵。routes/connector.ts)。ID が無い・期限切れなら、ふつうの処理に流す
    const conn = await db.connectors.forPath(cid)
    if (!conn) return { status: 404, body: '', unknown: true }
    const method = mcp.method()
    if (method !== 'POST' && method !== 'DELETE') return { status: 405, body: '', allow: 'POST, DELETE' }
    if (!mcp.originOk()) return { status: 403, body: JSON.stringify(rpcError(null, -32600, 'Forbidden origin')) }
    connId = conn.id
    const url = connectorUrl(conn.path_id)
    const challenge = `Bearer realm="sitepress", resource_metadata="${site.url}/.well-known/oauth-protected-resource${url.slice(site.url.length)}"`
    if (!mcp.hasToken()) return { status: 401, body: JSON.stringify(rpcError(null, -32001, 'Authorization required')), wwwAuthenticate: challenge }
    const wait = mcp.authorize({ id: conn.id, user_id: conn.user_id, login: conn.login, name: conn.name, hash: conn.token_hash })
    if (wait > 0) return { status: 429, body: JSON.stringify(rpcError(null, -32001, `Too many failed attempts. Try again in ${wait} seconds`)), retryAfter: wait }
    if (wait < 0) return { status: 401, body: JSON.stringify(rpcError(null, -32001, 'The access token is not valid')), wwwAuthenticate: `${challenge}, error="invalid_token"` }
    await db.connectors.touch(conn.id, mcp.ip())
  } else {
    const prefix = mcp.keyPrefix()
    const row = prefix ? await db.apiKeys.forPrefix(prefix) : null
    const wait = mcp.authorize(row)
    if (wait > 0) return { status: 429, body: JSON.stringify(rpcError(null, -32001, `Too many failed attempts. Try again in ${wait} seconds`)), retryAfter: wait }
    if (wait < 0 || !row) return { status: 401, body: JSON.stringify(rpcError(null, -32001, 'The API key is not valid')) }
    await db.apiKeys.touch(row.id, mcp.ip())
  }
  const rules = await getRules()
  if (!rules.enabled) return { status: 403, body: JSON.stringify(rpcError(null, -32001, 'AI access is turned off in the admin (AI Access)')) }

  // ---- 一時的な入口の MCP の接続(Mcp-Session-Id)。入口(URL)ごとに管理し、ほかの入口の接続 ID は通さない
  if (connId && mcp.method() === 'DELETE') {
    return (await db.mcpSessions.delete(connId, mcp.session())) ? { status: 204, body: '' } : { status: 404, body: JSON.stringify(rpcError(null, -32001, 'Session not found')) }
  }

  // ---- JSON-RPC
  let msg: unknown
  try {
    msg = JSON.parse(mcp.body())
  } catch {
    return { status: 400, body: JSON.stringify(rpcError(null, -32700, 'Parse error')) }
  }
  let sessionId: string | undefined
  if (connId) {
    const isInit = (m: any) => m && typeof m === 'object' && m.method === 'initialize'
    if (Array.isArray(msg) ? msg.some(isInit) : isInit(msg)) {
      sessionId = await db.mcpSessions.create(connId)
    } else {
      const sid = mcp.session()
      if (sid === '') return { status: 400, body: JSON.stringify(rpcError(null, -32600, 'Mcp-Session-Id is required. Send initialize first')) }
      // 無い・閉じた接続は 404(クライアントは initialize からやり直す)
      if (!(await db.mcpSessions.valid(connId, sid))) return { status: 404, body: JSON.stringify(rpcError(null, -32001, 'Session not found. Send initialize again')) }
    }
  }
  if (Array.isArray(msg)) {
    // まとめて送られたもの(2025-03-26 の形)。通知だけなら 202
    if (msg.length === 0 || msg.length > 50) return { status: 400, body: JSON.stringify(rpcError(null, -32600, 'Invalid batch')) }
    const out: unknown[] = []
    for (const m of msg) {
      const r = await dispatch(m, rules)
      if (r !== null) out.push(r)
    }
    return out.length ? { status: 200, body: JSON.stringify(out), sessionId } : { status: 202, body: '', sessionId }
  }
  const r = await dispatch(msg, rules)
  return r === null ? { status: 202, body: '', sessionId } : { status: 200, body: JSON.stringify(r), sessionId }
}

/** 1 つのメッセージを処理する。通知(id が無い)と応答には null を返す(何も返さない) */
async function dispatch(m: any, rules: McpRules): Promise<unknown> {
  if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0') return rpcError(null, -32600, 'Invalid Request')
  const isRequest = typeof m.method === 'string' && m.id !== undefined && m.id !== null
  if (!isRequest) return null
  const id = m.id
  const params = m.params && typeof m.params === 'object' ? m.params : {}
  switch (m.method) {
    case 'initialize': {
      const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
      return {
        jsonrpc: '2.0', id,
        result: {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: instructions(rules),
        },
      }
    }
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} }
    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: TOOLS.filter(t => allowed(t, rules)).map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations })) } }
    case 'tools/call': {
      const tool = TOOLS.find(t => t.name === params.name)
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${String(params.name)}`)
      if (!allowed(tool, rules)) return { jsonrpc: '2.0', id, result: toolResult({ error: `This tool is not allowed by the AI Access rules (${tool.rule})` }, true) }
      const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {}
      try {
        const out = await tool.run(args, rules)
        return { jsonrpc: '2.0', id, result: toolResult(out, out !== null && typeof out === 'object' && (out as any).ok === false) }
      } catch (e) {
        // 入力の誤りは道具のエラーとして返す(AI が直して呼び直せるように)
        return { jsonrpc: '2.0', id, result: toolResult({ ok: false, error: String((e as Error).message ?? e) }, true) }
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${m.method}`)
  }
}

function toolResult(out: unknown, isError: boolean) {
  return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], isError }
}

function instructions(r: McpRules): string {
  return [
    'This is the sitepress CMS of ' + (site.url || 'this site') + '.',
    'Content lives in virtual databases (directories) that contain lists (many records) and scalars (one record). Call get_site_structure first to learn the lists and their fields (custom fields are addressed by key).',
    'Record bodies are HTML; they are sanitized on save. Every save keeps a revision.',
    r.publish ? 'You may publish records.' : 'You cannot publish: new records are saved as drafts, and changes to published records are kept as a draft revision that a person reviews and publishes in the admin.',
    r.trash ? 'You may move records to the Trash (never delete permanently).' : 'You cannot move records to the Trash.',
  ].join('\n')
}

// ------------------------------------------------------------------ 道具

interface Tool {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  annotations?: Record<string, unknown>
  /** 必要なルール(無ければ常に使える) */
  rule?: keyof McpRules
  run: (a: Record<string, any>, rules: McpRules) => Promise<unknown>
}

function allowed(t: Tool, r: McpRules): boolean {
  return t.rule === undefined || r[t.rule] === true
}

const READ = { readOnlyHint: true, openWorldHint: false }
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false }

const S = {
  str: (description: string) => ({ type: 'string', description }),
  int: (description: string) => ({ type: 'integer', description }),
  bool: (description: string) => ({ type: 'boolean', description }),
  obj: (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false }),
}
const LIST_REF = { anyOf: [{ type: 'string' }, { type: 'integer' }], description: "The list or scalar: its path like 'ramen/shops' or its id" }

// ---- 入力の取り出し(誤りは Error にして道具のエラーで返す)

function argStr(a: Record<string, any>, k: string, max: number, required = false): string | undefined {
  const v = a[k]
  if (v === undefined || v === null) {
    if (required) throw new Error(`${k} is required`)
    return undefined
  }
  if (typeof v !== 'string') throw new Error(`${k} must be a string`)
  if (v.length > max) throw new Error(`${k} is too long (up to ${max} characters)`)
  return v
}

function argInt(a: Record<string, any>, k: string, required = false): number | undefined {
  const v = a[k]
  if (v === undefined || v === null) {
    if (required) throw new Error(`${k} is required`)
    return undefined
  }
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw new Error(`${k} must be an integer`)
  return v
}

function argBool(a: Record<string, any>, k: string): boolean | undefined {
  const v = a[k]
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'boolean') throw new Error(`${k} must be true or false`)
  return v
}

async function nodeArg(a: Record<string, any>, k: string, kinds: string[]): Promise<NodeDef> {
  const v = a[k]
  if (typeof v !== 'string' && typeof v !== 'number') throw new Error(`${k} is required (a path or an id)`)
  const n = await db.nodes.get(typeof v === 'string' && /^[0-9]+$/.test(v) ? Number(v) : v)
  if (!n || !kinds.includes(n.kind)) throw new Error(`${k}: ${kinds.join(' or ')} not found: ${String(v)}`)
  return n
}

// ---- 出力の形

/** 公開ページの URL(公開中のレコードだけ。スカラと、詳細ページの無い子のリストは null) */
/**
 * 公開側の URL の決まり(routes/sitemap.ts・routes/content.ts と同じ)。1 回の要求の中で 1 度だけ作る。
 *  - pages/pages: /<slug>(home はトップ)
 *  - articles/articles: /<カテゴリー>(slug がカテゴリーと同じ記事)か /<カテゴリー>/<slug>。詳細ページのひな形の記事は無し
 *  - 読み込み元のリスト(公開中の記事が fields.source で指しているリスト。ramen/shops など): /<その記事のカテゴリー>/<slug>
 */
let urlRules: { detail: Map<number, string>; articles: number; pages: number } | null = null
async function loadUrlRules() {
  if (urlRules) return urlRules
  const detail = new Map<number, string>()
  const art = await db.nodes.get('articles/articles')
  const pages = await db.nodes.get('pages/pages')
  if (art) {
    for (const r of (await db.records.find({ list: art.id, status: 'publish', limit: 200 })).items) {
      const c = r.categories[0]
      if (!c || !r.fields.source || r.fields.view === 'search') continue
      const src = await db.nodes.get(String(r.fields.source))
      if (src && src.kind === 'list' && !detail.has(src.id)) detail.set(src.id, c.slug)
    }
  }
  urlRules = { detail, articles: art ? art.id : 0, pages: pages ? pages.id : 0 }
  return urlRules
}

/** 公開中のレコードの公開側の URL。公開されていない・公開側にページが無いリストなら null */
async function publicUrl(list: NodeDef | undefined, r: { slug: string; status: string; categories: { slug: string }[]; fields: Record<string, unknown> }): Promise<string | null> {
  if (!list || list.kind !== 'list' || r.status !== 'publish') return null
  const u = await loadUrlRules()
  if (list.id === u.pages) return r.slug === 'home' ? `${site.url}/` : `${site.url}/${r.slug}`
  if (list.id === u.articles) {
    const c = r.categories[0]
    // 読み込み元のリストの詳細ページのひな形(検索ページ以外)は、それ自体のページを持たない
    if (!c || (r.fields.source && r.fields.view !== 'search')) return null
    return r.slug === c.slug ? `${site.url}/${c.slug}` : `${site.url}/${c.slug}/${r.slug}`
  }
  const cat = u.detail.get(list.id)
  return cat ? `${site.url}/${cat}/${r.slug}` : null
}

async function itemOut(r: RecordItem, list: NodeDef | undefined) {
  return {
    id: r.id, slug: r.slug, title: r.title, status: r.status, owner_id: r.owner_id, fields: r.fields,
    categories: r.categories.map(c => c.slug), updated_at: r.updated_at, published_at: r.published_at, url: await publicUrl(list, r),
  }
}

const bodyHtml = (blocks: { html: string }[]) => blocks.map(b => b.html).join('\n')

async function fieldsOut(listId: number) {
  return (await db.fields.list(listId)).map(f => ({
    key: f.key, label: f.label, input: f.input, required: f.required, searchable: f.searchable,
    ...(f.options.length ? { options: f.options } : {}),
  }))
}

// ---- 一覧

const TOOLS: Tool[] = [
  {
    name: 'get_site_structure',
    description: 'Lists every virtual database with its directories, lists and scalars, their custom fields and record counts, and the AI Access rules in effect. Call this first.',
    inputSchema: S.obj({}),
    annotations: READ,
    run: async (_a, rules) => {
      const counts = await db.nodes.counts()
      const walk = async (parentId: number): Promise<unknown[]> => {
        const out: unknown[] = []
        for (const n of await db.nodes.children(parentId)) {
          if (n.kind === 'dir') out.push({ kind: 'dir', path: n.path, id: n.id, title: n.title, children: await walk(n.id) })
          else {
            const parent = n.config.parent_list ? await db.nodes.get(n.config.parent_list) : null
            out.push({
              kind: n.kind, path: n.path, id: n.id, title: n.title, records: counts[n.id] ?? 0,
              url_prefix: n.kind === 'list' ? n.config.url_prefix ?? '' : undefined, has_body: n.config.has_body !== false,
              parent_list: parent ? parent.path : undefined, fields: await fieldsOut(n.id),
            })
          }
        }
        return out
      }
      const vdbs: unknown[] = []
      for (const v of await db.nodes.vdbs()) vdbs.push({ kind: 'dir', path: v.path, id: v.id, title: v.title, children: await walk(v.id) })
      return { site: site.url, rules, virtual_databases: vdbs }
    },
  },
  {
    name: 'get_list',
    description: 'Shows one list or scalar: its settings, custom fields (with choices for select and radio fields) and categories.',
    inputSchema: S.obj({ list: LIST_REF }, ['list']),
    annotations: READ,
    run: async a => {
      const n = await nodeArg(a, 'list', ['list', 'scalar'])
      return {
        kind: n.kind, path: n.path, id: n.id, title: n.title, config: n.config, fields: await fieldsOut(n.id),
        categories: (await db.categories.list(n.id)).map(c => ({ id: c.id, slug: c.slug, name: c.name, parent_id: c.parent_id, description: c.description, records: c.count })),
      }
    },
  },
  {
    name: 'find_records',
    description: 'Searches the records of a list. Returns summaries (no body); use get_record for the full record.',
    inputSchema: S.obj({
      list: LIST_REF,
      search: S.str('Words to find in the title and body'),
      status: { type: 'string', enum: ['all', 'draft', 'publish', 'trash'], description: "Default 'all' (everything except the Trash)" },
      category: { anyOf: [{ type: 'string' }, { type: 'integer' }], description: 'Category slug or id (includes its subcategories)' },
      owner_id: S.int('Child lists: the id of the parent record'),
      where: { type: 'object', description: "Conditions by field key or fixed column, e.g. {\"area\": \"north\", \"price\": {\"le\": \"1000\"}}. Operators: eq ne lt le gt ge like. Custom fields compare as text" },
      order: { type: 'object', description: "e.g. {\"updated_at\": \"desc\"}" },
      limit: S.int('1-100, default 20'),
      offset: S.int('Default 0'),
    }, ['list']),
    annotations: READ,
    run: async a => {
      const n = await nodeArg(a, 'list', ['list', 'scalar'])
      const limit = Math.min(100, Math.max(1, argInt(a, 'limit') ?? 20))
      let category: number | undefined
      if (a.category !== undefined && a.category !== null) category = await categoryId(n.id, a.category)
      const r = await db.records.find({
        list: n.id, search: argStr(a, 'search', 200), status: (argStr(a, 'status', 10) as any) ?? 'all', category, owner: argInt(a, 'owner_id'),
        where: a.where && typeof a.where === 'object' ? a.where : undefined, order: a.order && typeof a.order === 'object' ? a.order : undefined,
        limit, offset: Math.max(0, argInt(a, 'offset') ?? 0),
      })
      return { total: r.total, counts: r.counts, items: await Promise.all(r.items.map(x => itemOut(x, n))) }
    },
  },
  {
    name: 'get_record',
    description: 'Reads one record with its body HTML, custom fields and categories. If a published record has an unpublished draft revision, that draft is included as pending_draft.',
    inputSchema: S.obj({ id: S.int('Record id') }, ['id']),
    annotations: READ,
    run: async a => {
      const r = await db.records.get(argInt(a, 'id', true)!)
      if (!r) throw new Error('Record not found')
      const list = (await db.nodes.get(r.list_id)) ?? undefined
      const out: Record<string, unknown> = { ...(await itemOut(r, list)), list: list?.path, body_html: bodyHtml(r.body) }
      if (r.pendingDraft) {
        const rev = await db.revisions.get(r.pendingDraft.id)
        if (rev) out.pending_draft = { revision_id: rev.id, created_at: rev.created_at, title: rev.data.title, slug: rev.data.slug, body_html: bodyHtml(rev.data.body), fields: rev.data.fields, categories: rev.data.categories }
      }
      return out
    },
  },
  {
    name: 'save_record',
    description: 'Creates a record (give list) or updates one (give id). On update, only the values you pass change; fields are merged by key. ' +
      'Whether it is published depends on the AI Access rules; the result says what happened.',
    inputSchema: S.obj({
      id: S.int('Record id to update. Omit to create'),
      list: LIST_REF,
      title: S.str('Title (up to 200 characters)'),
      slug: S.str('URL slug: letters, numbers, - and _. Omit to keep (or, when creating, to use the id)'),
      body_html: S.str('Body as HTML (sanitized on save)'),
      fields: { type: 'object', description: 'Custom field values by key. select/radio take the choice value, checkbox true/false, date YYYY-MM-DD, image a URL' },
      categories: { type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'integer' }] }, description: 'Category slugs or ids (replaces the current ones)' },
      status: { type: 'string', enum: ['draft', 'publish'], description: 'Requested status. Without the publish rule, records stay drafts' },
      owner_id: S.int('Child lists: the id of the parent record'),
    }),
    annotations: WRITE,
    run: saveRecord,
  },
  {
    name: 'trash_records',
    description: 'Moves records to the Trash (they can be restored in the admin; nothing is deleted permanently).',
    inputSchema: S.obj({ ids: { type: 'array', items: { type: 'integer' }, maxItems: 100 } }, ['ids']),
    annotations: { ...WRITE, destructiveHint: true },
    rule: 'trash',
    run: async a => {
      const ids = Array.isArray(a.ids) ? a.ids.filter((x: unknown) => typeof x === 'number' && Number.isSafeInteger(x)).slice(0, 100) : []
      return { ok: true, moved: await db.records.trash(ids) }
    },
  },
  {
    name: 'save_category',
    description: 'Creates a category in a list (omit id) or changes one (give id).',
    inputSchema: S.obj({
      list: LIST_REF, id: S.int('Category id to change'), name: S.str('Name'), slug: S.str('Slug (letters, numbers, - and _)'),
      parent: { anyOf: [{ type: 'string' }, { type: 'integer' }], description: 'Parent category slug or id (0 for top level)' },
      description: S.str('Description'), sort: S.int('Order'),
    }, ['list']),
    annotations: WRITE,
    rule: 'categories',
    run: async a => {
      const n = await nodeArg(a, 'list', ['list'])
      const id = argInt(a, 'id')
      const cur = id === undefined ? null : (await db.categories.list(n.id)).find(c => c.id === id)
      if (id !== undefined && !cur) throw new Error('Category not found')
      const parent = a.parent === undefined || a.parent === null ? cur?.parent_id ?? 0 : a.parent === 0 || a.parent === '0' || a.parent === '' ? 0 : await categoryId(n.id, a.parent)
      const r = await db.categories.save(n.id, {
        id, name: argStr(a, 'name', 100) ?? cur?.name ?? '', slug: argStr(a, 'slug', 64) ?? cur?.slug ?? '', parent_id: parent,
        description: argStr(a, 'description', 1000) ?? cur?.description ?? '', sort: argInt(a, 'sort') ?? cur?.sort ?? 0,
      })
      return r.ok ? { ok: true, id: r.id } : { ok: false, errors: r.errors }
    },
  },
  {
    name: 'create_node',
    description: 'Creates a directory, list or scalar. Top level: only directories (virtual databases).',
    inputSchema: S.obj({
      parent: { anyOf: [{ type: 'string' }, { type: 'integer' }], description: "Parent directory path or id. Omit for the top level" },
      kind: { type: 'string', enum: ['dir', 'list', 'scalar'] },
      slug: S.str('Name: lowercase letters, numbers and _ (starts with a letter, up to 32)'),
      title: S.str('Label (up to 50 characters)'),
      url_prefix: S.str("Lists: the first part of public URLs, e.g. 'ramen'"),
      has_body: S.bool('Lists and scalars: whether records have a body (default true)'),
      parent_list: { anyOf: [{ type: 'string' }, { type: 'integer' }], description: 'Child lists: the parent list path or id' },
      sort: S.int('Order'),
    }, ['kind', 'slug', 'title']),
    annotations: WRITE,
    rule: 'structure',
    run: async a => {
      const parent = a.parent === undefined || a.parent === null || a.parent === '' ? null : await nodeArg(a, 'parent', ['dir'])
      const parentList = a.parent_list === undefined || a.parent_list === null ? null : await nodeArg(a, 'parent_list', ['list'])
      const r = await db.nodes.create({
        parent_id: parent ? parent.id : 0, kind: argStr(a, 'kind', 10, true)!, slug: argStr(a, 'slug', 64, true)!, title: argStr(a, 'title', 100, true)!,
        sort: argInt(a, 'sort') ?? 0,
        config: { url_prefix: argStr(a, 'url_prefix', 200) ?? '', has_body: argBool(a, 'has_body') ?? true, parent_list: parentList ? parentList.id : null },
      })
      return r.ok ? { ok: true, id: r.id, path: (await db.nodes.get(r.id!))?.path } : { ok: false, errors: r.errors }
    },
  },
  {
    name: 'save_field',
    description: 'Adds a custom field to a list or scalar, or changes the field with the same key. Changing the input type clears the stored values of that field.',
    inputSchema: S.obj({
      list: LIST_REF,
      key: S.str('Key: lowercase letters, numbers and _ (starts with a letter, up to 32)'),
      label: S.str('Label (up to 50 characters)'),
      input: { type: 'string', enum: ['text', 'textarea', 'number', 'date', 'select', 'radio', 'checkbox', 'image', 'html'] },
      options: { type: 'array', items: { type: 'object', properties: { value: { type: 'string' }, label: { type: 'string' } }, required: ['value'] }, description: 'Choices for select and radio' },
      required: S.bool('Required'), searchable: S.bool('Offer as a search filter'), list_show: S.bool('Show in the admin list'), sort: S.int('Order'),
    }, ['list', 'key']),
    annotations: WRITE,
    rule: 'structure',
    run: async a => {
      const n = await nodeArg(a, 'list', ['list', 'scalar'])
      const key = argStr(a, 'key', 32, true)!
      const cur = (await db.fields.list(n.id)).find(f => f.key === key)
      const r = await db.fields.save(n.id, {
        col: cur?.col, key, label: argStr(a, 'label', 50) ?? cur?.label ?? '', input: argStr(a, 'input', 20) ?? cur?.input ?? 'text',
        options: Array.isArray(a.options) ? a.options : cur?.options ?? [],
        required: argBool(a, 'required') ?? cur?.required ?? false, searchable: argBool(a, 'searchable') ?? cur?.searchable ?? false,
        list_show: argBool(a, 'list_show') ?? cur?.list_show ?? false, sort: argInt(a, 'sort') ?? cur?.sort ?? 0,
      })
      return r.ok ? { ok: true, key, created: !cur } : { ok: false, errors: r.errors }
    },
  },
  {
    name: 'upload_image',
    description: 'Uploads a JPEG, PNG, GIF or WebP image (base64, or a data: URL). Returns its URL for image fields or <img> in body HTML.',
    inputSchema: S.obj({ data_base64: S.str('The image file as base64') }, ['data_base64']),
    annotations: WRITE,
    rule: 'uploads',
    run: async a => {
      const r = uploads.saveBase64(argStr(a, 'data_base64', 8 * 1024 * 1024, true)!)
      return r.ok ? { ok: true, url: r.file.url, absolute_url: site.url + r.file.url, width: r.file.width, height: r.file.height, size: r.file.size } : { ok: false, error: r.error }
    },
  },
  {
    name: 'list_images',
    description: 'Lists uploaded images, newest first.',
    inputSchema: S.obj({ limit: S.int('1-200, default 50') }),
    annotations: READ,
    run: async a => {
      const limit = Math.min(200, Math.max(1, argInt(a, 'limit') ?? 50))
      return uploads.list().slice(0, limit).map(f => ({ url: f.url, width: f.width, height: f.height, size: f.size, time: f.time }))
    },
  },
]

/** カテゴリーの slug か id を id にする */
async function categoryId(listId: number, v: unknown): Promise<number> {
  const cats = await db.categories.list(listId)
  const c = typeof v === 'number' || /^[0-9]+$/.test(String(v)) ? cats.find(x => x.id === Number(v)) : cats.find(x => x.slug === String(v))
  if (!c) throw new Error(`Category not found: ${String(v)}`)
  return c.id
}

async function saveRecord(a: Record<string, any>, rules: McpRules): Promise<unknown> {
  const id = argInt(a, 'id')
  const title = argStr(a, 'title', 200)
  const slug = argStr(a, 'slug', 64)
  const body = argStr(a, 'body_html', 1048576)
  const want = argStr(a, 'status', 10)
  if (want !== undefined && want !== 'draft' && want !== 'publish') throw new Error("status must be 'draft' or 'publish'")
  if (a.fields !== undefined && (a.fields === null || typeof a.fields !== 'object' || Array.isArray(a.fields))) throw new Error('fields must be an object')
  const fields: Record<string, any> = a.fields ?? {}

  let cur: RecordFull | null = null
  let list: NodeDef
  if (id !== undefined) {
    cur = await db.records.get(id)
    if (!cur) throw new Error('Record not found')
    if (cur.status === 'trash') throw new Error('The record is in the Trash')
    list = (await db.nodes.get(cur.list_id))!
  } else {
    list = await nodeArg(a, 'list', ['list', 'scalar'])
  }
  const cats = Array.isArray(a.categories) ? await Promise.all(a.categories.slice(0, 100).map((c: unknown) => categoryId(list.id, c))) : undefined

  // 更新: 渡されなかった値は今のまま(公開中で、反映していない下書きの版があれば、その版を元にする)
  let base = { title: '', slug: '', body: '' , fields: {} as Record<string, FieldValue | string | null>, categories: [] as number[], owner_id: null as number | null, published_at: null as string | null }
  if (cur) {
    base = { title: cur.title, slug: cur.slug, body: bodyHtml(cur.body), fields: { ...cur.fields }, categories: cur.categories.map(c => c.id), owner_id: cur.owner_id, published_at: cur.published_at }
    if (cur.pendingDraft) {
      const rev = await db.revisions.get(cur.pendingDraft.id)
      if (rev) base = { ...base, title: rev.data.title, slug: rev.data.slug, body: bodyHtml(rev.data.body), fields: { ...rev.data.fields }, categories: rev.data.categories }
    }
  }

  // 状態: ルールで公開が許されていなければ、新規と下書きは下書き、公開中のものは下書きの版
  let status: 'draft' | 'publish'
  let asDraft = false
  let outcome: string
  if (rules.publish) {
    status = (want ?? (cur ? (cur.status as 'draft' | 'publish') : 'draft'))
    outcome = status === 'publish' ? 'published' : 'saved as a draft'
  } else if (cur && cur.status === 'publish') {
    status = 'publish'
    asDraft = true
    outcome = 'saved as an unpublished draft revision; the published page is unchanged until a person publishes it in the admin'
  } else {
    status = 'draft'
    outcome = want === 'publish' ? 'saved as a draft (publishing is not allowed by the AI Access rules)' : 'saved as a draft'
  }

  const r = await db.records.save({
    id: cur ? cur.id : undefined, list_id: list.id, owner_id: argInt(a, 'owner_id') ?? base.owner_id,
    title: title ?? base.title, slug: slug ?? base.slug, status, published_at: base.published_at,
    body: body ?? base.body, fields: { ...base.fields, ...fields } as any, categories: cats ?? base.categories, asDraft,
  })
  if (!r.ok) return { ok: false, errors: r.errors }
  const saved = (await db.records.get(r.id!))!
  return { ok: true, id: saved.id, status: saved.status, outcome, slug: saved.slug, url: await publicUrl(list, saved), admin_edit_url: `${site.url}${site.adminBase}/edit?id=${saved.id}` }
}
