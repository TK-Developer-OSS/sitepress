// 仮想データベース(最上位のディレクトリ)の一覧・作成・変更・削除
import { html, request, redirect, HTML } from 'sitepress'
import { db } from '../../lib/db/index.ts'
import { layout, adminUrl, flash, errorsList, fieldError, intParam, button } from '../lib/ui.ts'

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

export async function render() {
  await db.init()
  const editId = intParam(request.query.edit)
  let errors: Record<string, string> = {}
  let form: { slug?: string; title?: string; sort?: number } = {}

  if (request.method === 'POST') {
    const b = request.body
    if (str(b.do) === 'delete') {
      const res = await db.nodes.delete(intParam(str(b.id)))
      flash(res.ok ? 'Virtual database deleted.' : Object.values(res.errors)[0] ?? 'Could not delete.', res.ok ? 'success' : 'error')
      redirect(adminUrl('vdbs'), 303)
    }
    form = { slug: str(b.slug), title: str(b.title), sort: Number(str(b.sort) || 0) }
    const res = editId
      ? await db.nodes.update(editId, { title: form.title, sort: form.sort })
      : await db.nodes.create({ kind: 'dir', slug: form.slug!, title: form.title!, sort: form.sort })
    if (res.ok) {
      flash(editId ? 'Virtual database updated.' : 'Virtual database created. You can now add lists, scalars and directories in it.')
      redirect(editId ? adminUrl('vdbs') : adminUrl('dir', { id: res.id }), 303)
    }
    errors = res.errors
  }

  const vdbs = await db.nodes.vdbs()
  const editing = editId ? vdbs.find(v => v.id === editId) : undefined
  if (editId && !editing) redirect(adminUrl('vdbs'))
  if (request.method === 'GET' && editing) form = editing
  const kids = await Promise.all(vdbs.map(v => db.nodes.children(v.id)))

  const formHtml = html`
<form method="post" action="${adminUrl('vdbs', { edit: editId || undefined })}">
  ${HTML.csrfField()}
  <h2>${editing ? `Edit “${editing.title}”` : 'Add Virtual Database'}</h2>
  ${errorsList(errors)}
  <div class="form-field"><label for="slug">Name (lowercase)</label><input id="slug" name="slug" type="text" value="${form.slug ?? ''}" maxlength="32"${editing ? html` disabled` : html` required`}>${fieldError(errors, 'slug')}<p class="description">Used in paths. Cannot be changed later. Example: kyoto</p></div>
  <div class="form-field"><label for="title">Label</label><input id="title" name="title" type="text" value="${form.title ?? ''}" maxlength="50" required>${fieldError(errors, 'title')}<p class="description">Shown in the admin menu. Example: Kyoto</p></div>
  <div class="form-field"><label for="sort">Order</label><input id="sort" name="sort" type="number" value="${form.sort ?? 0}" class="small-text"></div>
  <p class="submit"><button type="submit" class="${button({ intent: 'primary' })}">${editing ? 'Update' : 'Add Virtual Database'}</button>${editing ? html` <a href="${adminUrl('vdbs')}">Cancel</a>` : ''}</p>
</form>`

  const table = html`
<table class="wp-list-table widefat striped">
  <thead><tr><th scope="col">Label</th><th scope="col">Name</th><th scope="col">Contents</th><th scope="col">Menu</th></tr></thead>
  <tbody>${vdbs.map((v, i) => html`<tr>
    <td><strong><a class="row-title" href="${adminUrl('dir', { id: v.id })}">${v.title}</a></strong>
      <div class="row-actions"><a href="${adminUrl('dir', { id: v.id })}">Open</a> | <a href="${adminUrl('vdbs', { edit: v.id })}">Edit</a>${kids[i].length === 0 ? html` |
        <form method="post" action="${adminUrl('vdbs')}" class="inline">${HTML.csrfField()}<input type="hidden" name="id" value="${v.id}"><button type="submit" name="do" value="delete" class="${button({ intent: 'link', tone: 'danger' })}" data-confirm="Delete “${v.title}”?">Delete</button></form>` : ''}</div></td>
    <td><code>${v.slug}</code></td>
    <td>${kids[i].length === 0 ? 'Empty' : kids[i].map(k => k.title).join(', ')}</td>
    <td>${v.hidden ? 'Hidden (child list)' : 'Shown'}</td>
  </tr>`)}</tbody>
</table>`

  const body = html`<div id="col-container"><div id="col-left">${formHtml}</div><div id="col-right">${table}</div></div>`
  return layout({ title: 'Virtual Databases', current: 'vdbs', body })
}
