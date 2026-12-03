// レコードの一覧(WordPress の「投稿一覧」と同じ操作)
// 状態の絞り込み・検索・カテゴリーの絞り込み・一括操作・ページ送り
import { html, request, redirect, HTML } from 'sitepress'
import { db } from '../../lib/db/index.ts'
import type { RecordStatus } from '../../lib/db/types.ts'
import { layout, adminUrl, flash, pagination, STATUS_LABEL, fmtDate, intParam, strParam, button, breadcrumb } from '../lib/ui.ts'

const PER_PAGE = 20

export async function render() {
  const list = intParam(request.query.list)
  const t = list ? await db.nodes.get(list) : null
  if (!t || t.kind !== 'list') redirect(adminUrl(''))
  // 子のリストは、親のレコードの編集画面から開く(owner で親のレコードを指す)
  const owner = intParam(request.query.owner) || undefined

  const statusQ = strParam(request.query.post_status)
  const status: RecordStatus | 'all' = statusQ === 'publish' || statusQ === 'draft' || statusQ === 'trash' ? statusQ : 'all'
  const search = strParam(request.query.s).slice(0, 200)
  const cat = intParam(request.query.cat)
  const page = intParam(request.query.paged, 1)
  const listUrl = (q: Record<string, string | number | undefined> = {}) =>
    adminUrl('records', { list, owner, post_status: status === 'all' ? undefined : status, s: search, cat: cat || undefined, ...q })

  // ---- 一括操作・行の操作(POST)
  if (request.method === 'POST') {
    // 行の操作ボタンは name="row" value="操作:id"、一括操作は action と post[]
    const row = /^(trash|untrash|delete):([1-9][0-9]{0,15})$/.exec(strParam(request.body.row))
    const action = row ? row[1] : strParam(request.body.action)
    const raw = request.body.post
    const ids = row ? [Number(row[2])] : (Array.isArray(raw) ? raw : []).filter((s: string) => /^[1-9][0-9]{0,15}$/.test(s)).map(Number)
    if (ids.length === 0) {
      flash('No items selected.', 'error')
    } else if (action === 'trash') {
      flash(`${await db.records.trash(ids)} item(s) moved to the Trash.`)
    } else if (action === 'untrash') {
      flash(`${await db.records.untrash(ids)} item(s) restored from the Trash (as drafts).`)
    } else if (action === 'delete') {
      flash(`${await db.records.delete(ids)} item(s) permanently deleted.`)
    } else {
      flash('Please select an action.', 'error')
    }
    redirect(listUrl({ paged: page > 1 ? page : undefined }), 303)
  }

  const fields = (await db.fields.list(list)).filter(f => f.list_show)
  const cats = await db.categories.list(list)
  const res = await db.records.find({ list, owner, status, search, category: cat || undefined, limit: PER_PAGE, offset: (page - 1) * PER_PAGE })
  const c = res.counts

  const tab = (s: RecordStatus | 'all', label: string, n: number) =>
    n === 0 && s !== 'all' ? '' :
    html`<li><a href="${adminUrl('records', { list, owner, post_status: s === 'all' ? undefined : s })}" class="${status === s ? 'current' : ''}">${label} <span class="count">(${n})</span></a></li>`

  const bulkOptions = status === 'trash'
    ? html`<option value="untrash">Restore</option><option value="delete">Delete permanently</option>`
    : html`<option value="trash">Move to Trash</option>`

  const rowActions = (id: number, rs: RecordStatus) => rs === 'trash'
    ? html`<span><button type="submit" name="row" value="untrash:${id}" class="${button({ intent: 'link' })}">Restore</button></span> | <span class="delete"><button type="submit" name="row" value="delete:${id}" class="${button({ intent: 'link', tone: 'danger' })}" data-confirm="This will permanently delete the item. This cannot be undone. Continue?">Delete Permanently</button></span>`
    : html`<span><a href="${adminUrl('edit', { id })}">Edit</a></span> | <span class="trash"><button type="submit" name="row" value="trash:${id}" class="${button({ intent: 'link', tone: 'danger' })}">Trash</button></span> | <span><a href="${adminUrl('preview', { id })}" target="_blank" rel="noopener">Preview</a></span>`

  const rows = res.items.map(r => html`<tr>
    <th scope="row" class="check-column"><input type="checkbox" name="post[]" value="${r.id}" aria-label="Select ${r.title || '(no title)'}"></th>
    <td class="title column-primary">
      <strong>${r.status === 'trash' ? html`<span>${r.title || '(no title)'}</span>` : html`<a class="row-title" href="${adminUrl('edit', { id: r.id })}">${r.title || '(no title)'}</a>`}${r.status === 'draft' && status !== 'draft' ? html` — <span class="post-state">Draft</span>` : ''}</strong>
      <div class="row-actions">${rowActions(r.id, r.status)}</div>
    </td>
    <td>${r.categories.length ? r.categories.map((x, i) => html`${i ? ', ' : ''}<a href="${adminUrl('records', { list, cat: x.id })}">${x.name}</a>`) : '—'}</td>
    ${fields.map(f => html`<td>${f.input === 'checkbox' ? (r.fields[f.key] ? '✓' : '') : f.input === 'select' || f.input === 'radio' ? (f.options.find(o => o.value === r.fields[f.key])?.label ?? '') : f.input === 'html' ? HTML.text(String(r.fields[f.key] ?? '')).slice(0, 50) : String(r.fields[f.key] ?? '').slice(0, 50)}</td>`)}
    <td class="date">${STATUS_LABEL[r.status]}<br>${fmtDate(r.status === 'publish' ? r.published_at : r.updated_at)}</td>
  </tr>`)

  const body = html`${await breadcrumb(list, 'All')}
<ul class="subsubsub">${tab('all', 'All', c.all)}${tab('publish', 'Published', c.publish)}${tab('draft', 'Drafts', c.draft)}${tab('trash', 'Trash', c.trash)}</ul>
<form method="get" action="${adminUrl('records')}" class="search-box">
  <input type="hidden" name="list" value="${list}">
  ${owner ? html`<input type="hidden" name="owner" value="${owner}">` : ''}
  ${status !== 'all' ? html`<input type="hidden" name="post_status" value="${status}">` : ''}
  <label class="screen-reader-text" for="post-search-input">Search ${t!.title}:</label>
  <input type="search" id="post-search-input" name="s" value="${search}">
  <button type="submit" class="${button()}">Search ${t!.title}</button>
</form>
<form method="post" action="${listUrl({ paged: page > 1 ? page : undefined })}" id="posts-filter">
  ${HTML.csrfField()}
  <div class="tablenav top">
    <div class="alignleft actions">
      <label class="screen-reader-text" for="bulk-action-selector">Select bulk action</label>
      <select id="bulk-action-selector" name="action"><option value="">Bulk actions</option>${bulkOptions}</select>
      <button type="submit" class="${button()}" data-confirm-if-delete="This will permanently delete the selected items. This cannot be undone. Continue?">Apply</button>
    </div>
    <div class="alignleft actions">
      <label class="screen-reader-text" for="cat-filter">Filter by category</label>
      <select id="cat-filter" class="js-cat-filter" data-url="${listUrl({ cat: undefined })}">
        <option value="">All Categories</option>
        ${cats.map(x => html`<option value="${x.id}"${x.id === cat ? html` selected` : ''}>${'\u00a0\u00a0\u00a0'.repeat(x.depth)}${x.name}</option>`)}
      </select>
    </div>
    ${pagination(res.total, page, PER_PAGE, p => listUrl({ paged: p }))}
  </div>
  <table class="wp-list-table widefat striped">
    <thead><tr>
      <td class="check-column"><input type="checkbox" class="js-check-all" aria-label="Select all"></td>
      <th scope="col">Title</th><th scope="col">Categories</th>
      ${fields.map(f => html`<th scope="col">${f.label}</th>`)}
      <th scope="col">Date</th>
    </tr></thead>
    <tbody>${rows.length ? rows : html`<tr class="no-items"><td colspan="${4 + fields.length}">No ${t!.title} found.</td></tr>`}</tbody>
  </table>
  <div class="tablenav bottom">${pagination(res.total, page, PER_PAGE, p => listUrl({ paged: p }))}</div>
</form>`

  return layout({
    title: search ? `${t!.title} — Search results for “${search}”` : t!.title,
    current: 'node', node: list,
    action: t!.config.parent_list && !owner ? undefined : { label: 'Add New', href: adminUrl('edit', { list, owner }) },
    body,
  })
}
