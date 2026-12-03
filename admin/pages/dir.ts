// ディレクトリの画面: パンくず、中身(ディレクトリ・リスト・スカラ)の表、ここで作る・設定を変える・削除する
import { html, request, redirect, HTML, type SafeHtml } from 'sitepress'
import { db } from '../../lib/db/index.ts'
import type { NodeDef } from '../../lib/db/types.ts'
import { layout, adminUrl, flash, errorsList, fieldError, intParam, button, breadcrumb, nodeUrl, KIND_LABEL } from '../lib/ui.ts'

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

interface Form { kind: string; slug: string; title: string; sort: number; url_prefix: string; has_body: boolean; parent_list: number }

export async function render() {
  const id = intParam(request.query.id)
  const dir = id ? await db.nodes.get(id) : null
  if (!dir || dir.kind !== 'dir') redirect(adminUrl('vdbs'))
  const editId = intParam(request.query.edit)
  let errors: Record<string, string> = {}
  let form: Form = { kind: 'list', slug: '', title: '', sort: 0, url_prefix: '', has_body: true, parent_list: 0 }

  if (request.method === 'POST') {
    const b = request.body
    if (str(b.do) === 'delete') {
      const res = await db.nodes.delete(intParam(str(b.id)))
      flash(res.ok ? 'Deleted.' : Object.values(res.errors)[0] ?? 'Could not delete.', res.ok ? 'success' : 'error')
      redirect(adminUrl('dir', { id }), 303)
    }
    form = {
      kind: str(b.kind), slug: str(b.slug), title: str(b.title), sort: Number(str(b.sort) || 0),
      url_prefix: str(b.url_prefix), has_body: b.has_body === '1', parent_list: intParam(str(b.parent_list)),
    }
    const config = { url_prefix: form.url_prefix, has_body: form.has_body, parent_list: form.parent_list || null }
    const res = editId
      ? await db.nodes.update(editId, { title: form.title, sort: form.sort, config })
      : await db.nodes.create({ parent_id: id, kind: form.kind, slug: form.slug, title: form.title, sort: form.sort, config })
    if (res.ok) {
      flash(editId ? 'Settings updated.' : `${KIND_LABEL[form.kind] ?? 'Item'} created.`)
      redirect(adminUrl('dir', { id }), 303)
    }
    errors = res.errors
  }

  const kids = await db.nodes.children(id)
  const counts = await db.nodes.counts()
  const editing = editId ? kids.find(k => k.id === editId) : undefined
  if (editId && !editing) redirect(adminUrl('dir', { id }))
  if (request.method === 'GET' && editing) {
    form = {
      kind: editing.kind, slug: editing.slug, title: editing.title, sort: editing.sort, url_prefix: editing.config.url_prefix ?? '',
      has_body: editing.config.has_body !== false, parent_list: editing.config.parent_list ?? 0,
    }
  }
  // 親のリストに選べるのは、ほかの仮想データベースも含めた全部のリスト
  const allLists: NodeDef[] = []
  for (const v of await db.nodes.vdbs()) await collectLists(v.id, allLists)

  const kindChoice = editing
    ? html`<p><strong>${KIND_LABEL[editing.kind]}</strong> <code>${editing.path}</code></p>`
    : html`<div class="form-field"><label for="kind">Type</label><select id="kind" name="kind">${['list', 'scalar', 'dir'].map(k => html`<option value="${k}"${form.kind === k ? html` selected` : ''}>${KIND_LABEL[k]}</option>`)}</select>${fieldError(errors, 'kind')}
      <p class="description">List: a table that holds any number of records. Scalar: a single record (such as site settings). Directory: a container for more items.</p></div>`

  const formHtml = html`
<form method="post" action="${adminUrl('dir', { id, edit: editId || undefined })}">
  ${HTML.csrfField()}
  <h2>${editing ? `Settings for “${editing.title}”` : 'Add New Here'}</h2>
  ${errorsList(errors)}
  ${kindChoice}
  <div class="form-field"><label for="slug">Name (lowercase)</label><input id="slug" name="slug" type="text" value="${form.slug}" maxlength="32"${editing ? html` disabled` : html` required`}>${fieldError(errors, 'slug')}<p class="description">Used in paths. Cannot be changed later. Example: shops</p></div>
  <div class="form-field"><label for="title">Label</label><input id="title" name="title" type="text" value="${form.title}" maxlength="50" required>${fieldError(errors, 'title')}</div>
  <fieldset class="form-field"><legend>List and scalar settings</legend>
    <label><input type="checkbox" name="has_body" value="1"${form.has_body ? html` checked` : ''}> Use the content editor</label>
    <p><label for="url_prefix">URL prefix (lists)</label><br><input id="url_prefix" name="url_prefix" type="text" value="${form.url_prefix}" maxlength="200">${fieldError(errors, 'url_prefix')}</p>
    <p><label for="parent_list">Parent list (to make this a child list)</label><br><select id="parent_list" name="parent_list"><option value="0">None</option>${allLists.filter(l => l.id !== editId).map(l => html`<option value="${l.id}"${form.parent_list === l.id ? html` selected` : ''}>${l.path} (${l.title})</option>`)}</select>${fieldError(errors, 'parent_list')}
      <span class="description">Records of a child list are added from the edit screen of a record in the parent list. Virtual databases that hold child lists are not shown in the menu.</span></p>
  </fieldset>
  <div class="form-field"><label for="sort">Order</label><input id="sort" name="sort" type="number" value="${form.sort}" class="small-text"></div>
  <p class="submit"><button type="submit" class="${button({ intent: 'primary' })}">${editing ? 'Update' : 'Add'}</button>${editing ? html` <a href="${adminUrl('dir', { id })}">Cancel</a>` : ''}</p>
</form>`

  const actions = (k: NodeDef): SafeHtml => html`<a href="${nodeUrl(k)}">Open</a> | <a href="${adminUrl('dir', { id, edit: k.id })}">Settings</a>${k.kind !== 'dir' ? html` | <a href="${adminUrl('fields', { list: k.id })}">Fields</a>` : ''}${k.kind === 'list' ? html` | <a href="${adminUrl('categories', { list: k.id })}">Categories</a>` : ''} |
    <form method="post" action="${adminUrl('dir', { id })}" class="inline">${HTML.csrfField()}<input type="hidden" name="id" value="${k.id}"><button type="submit" name="do" value="delete" class="${button({ intent: 'link', tone: 'danger' })}" data-confirm="Delete “${k.title}”? (Items that are not empty cannot be deleted.)">Delete</button></form>`

  const table = html`
<table class="wp-list-table widefat striped">
  <thead><tr><th scope="col">Label</th><th scope="col">Type</th><th scope="col">Path</th><th scope="col" class="num">Count</th></tr></thead>
  <tbody>${kids.length === 0 ? html`<tr class="no-items"><td colspan="4">Nothing here yet. Use the form on the left to add one.</td></tr>` : kids.map(k => html`<tr>
    <td><strong><a class="row-title" href="${nodeUrl(k)}">${k.title}</a></strong><div class="row-actions">${actions(k)}</div></td>
    <td>${KIND_LABEL[k.kind]}${k.config.parent_list ? html` (child list)` : ''}</td>
    <td><code>${k.path}</code></td>
    <td class="num">${k.kind === 'dir' ? '' : counts[k.id] ?? 0}</td>
  </tr>`)}</tbody>
</table>`

  const body = html`${await breadcrumb(id)}<div id="col-container"><div id="col-left">${formHtml}</div><div id="col-right">${table}</div></div>`
  return layout({ title: dir!.title, current: 'node', node: id, body })
}

async function collectLists(id: number, out: NodeDef[]): Promise<void> {
  for (const k of await db.nodes.children(id)) {
    if (k.kind === 'list') out.push(k)
    else if (k.kind === 'dir') await collectLists(k.id, out)
  }
}
