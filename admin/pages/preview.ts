// プレビュー(別タブで開く)
//   POST: 編集画面の「プレビュー」ボタン。送られた内容を保存せずに表示する(?list=…&id=…&owner=…)
//   GET : ?id=… 保存済みの内容、?rev=… 版の内容
import { html, request, redirect } from 'sitepress'
import { db } from '../../lib/db/index.ts'
import type { Block, CategoryDef } from '../../lib/db/types.ts'
import { renderRecord, type ViewData } from '../../lib/recordView.ts'
import { adminUrl, intParam } from '../lib/ui.ts'

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const pick = (cats: CategoryDef[], ids: (number | string)[]) => cats.filter(c => ids.map(Number).includes(c.id))

export async function render() {
  let list = intParam(request.query.list)
  let data: ViewData | null = null
  let label = ''

  if (request.method === 'POST') {
    const id = intParam(request.query.id) || undefined
    if (id) list = (await db.records.get(id))?.list_id ?? list
    const fields = await db.fields.list(list)
    const b = request.body
    const f: Record<string, string> = {}
    for (const d of fields) f[d.key] = d.input === 'checkbox' ? (b['f_' + d.key] === '1' ? '1' : '') : str(b['f_' + d.key])
    const n = await db.records.normalize({
      list_id: list, owner_id: intParam(request.query.owner) || null, title: str(b.title), slug: str(b.slug), status: 'draft',
      published_at: str(b.published_at), body: str(b.body), fields: f, categories: Array.isArray(b.categories) ? b.categories : [],
    })
    data = {
      title: n.data.title, body: n.data.body, fields: n.data.fields, published_at: n.data.published_at,
      categories: pick(await db.categories.list(list), n.data.categories),
    }
    label = 'This is a preview of unsaved changes.'
  } else {
    const revId = intParam(request.query.rev)
    if (revId) {
      const rev = await db.revisions.get(revId)
      const rec = rev ? await db.records.get(rev.record_id) : null
      if (rev && rec) {
        list = rec.list_id
        data = {
          title: rev.data.title, body: rev.data.body as Block[], fields: rev.data.fields ?? {}, published_at: rev.data.published_at,
          categories: pick(await db.categories.list(list), rev.data.categories ?? []),
        }
        label = `This is a preview of the revision from ${rev.created_at.slice(0, 16)}.`
      }
    } else {
      const rec = await db.records.get(intParam(request.query.id))
      if (rec) {
        list = rec.list_id
        data = rec
        label = rec.status === 'publish' ? 'This is the published content.' : 'This is a preview of the draft.'
      }
    }
  }
  const t = list ? await db.nodes.get(list) : null
  if (!data || !t) redirect(adminUrl(''))
  const banner = html`<div class="preview-banner" role="note"><strong>Preview</strong> — ${label} Only administrators can see this page.</div>`
  return renderRecord(data!, t!, await db.fields.list(list), banner)
}
