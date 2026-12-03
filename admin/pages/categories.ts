// カテゴリー(WordPress と同じ: 左に追加のフォーム、右にツリーの一覧。?edit=id で編集)
import { html, request, redirect, HTML } from 'sitepress'
import { db } from '../../lib/db/index.ts'
import type { CategoryDef } from '../../lib/db/types.ts'
import { layout, adminUrl, flash, errorsList, fieldError, intParam, button, breadcrumb } from '../lib/ui.ts'

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

export async function render() {
  const list = intParam(request.query.list)
  const t = list ? await db.nodes.get(list) : null
  if (!t || t.kind !== 'list') redirect(adminUrl(''))
  const editId = intParam(request.query.edit)
  let errors: Record<string, string> = {}
  let form: Partial<CategoryDef> = {}

  if (request.method === 'POST') {
    const b = request.body
    if (str(b.do) === 'delete') {
      const res = await db.categories.delete(list, intParam(str(b.id)))
      flash(res.ok ? 'Category deleted (its child categories were moved up one level).' : 'Could not delete the category.', res.ok ? 'success' : 'error')
      redirect(adminUrl('categories', { list }), 303)
    }
    form = { id: editId || undefined, name: str(b.name), slug: str(b.slug), parent_id: Number(str(b.parent_id) || 0), description: str(b.description), sort: Number(str(b.sort) || 0) }
    const res = await db.categories.save(list, form)
    if (res.ok) {
      flash(editId ? 'Category updated.' : 'Category added.')
      redirect(adminUrl('categories', { list }), 303)
    }
    errors = res.errors
  }

  const cats = await db.categories.list(list)
  const editing = editId ? cats.find(c => c.id === editId) : undefined
  if (editId && !editing) redirect(adminUrl('categories', { list }))
  if (request.method === 'GET' && editing) form = editing
  // 編集中のカテゴリー自身と子孫は親に選べない
  const parentChoices = cats.filter(c => !editing || !c.path.startsWith(editing.path))

  const formHtml = html`
<form method="post" action="${adminUrl('categories', { list, edit: editId || undefined })}" class="${editing ? 'edit-tag' : 'add-tag'}">
  ${HTML.csrfField()}
  <h2>${editing ? 'Edit Category' : 'Add New Category'}</h2>
  ${errorsList(errors)}
  <div class="form-field"><label for="tag-name">Name</label><input id="tag-name" name="name" type="text" value="${form.name ?? ''}" maxlength="100" required>${fieldError(errors, 'name')}<p class="description">The name as it appears on your site.</p></div>
  <div class="form-field"><label for="tag-slug">Slug</label><input id="tag-slug" name="slug" type="text" value="${form.slug ?? ''}" maxlength="64">${fieldError(errors, 'slug')}<p class="description">Used in URLs. Letters, numbers, - and _ only. Generated automatically if left blank.</p></div>
  <div class="form-field"><label for="parent">Parent Category</label><select id="parent" name="parent_id"><option value="0">None</option>${parentChoices.map(c => html`<option value="${c.id}"${c.id === form.parent_id ? html` selected` : ''}>${'\u00a0\u00a0\u00a0'.repeat(c.depth)}${c.name}</option>`)}</select>${fieldError(errors, 'parent_id')}</div>
  <div class="form-field"><label for="tag-description">Description</label><textarea id="tag-description" name="description" rows="4">${form.description ?? ''}</textarea></div>
  <div class="form-field"><label for="tag-sort">Order</label><input id="tag-sort" name="sort" type="number" value="${form.sort ?? 0}" class="small-text"><p class="description">Sorted in ascending order, then by name.</p></div>
  <p class="submit"><button type="submit" class="${button({ intent: 'primary' })}">${editing ? 'Update' : 'Add New Category'}</button>${editing ? html` <a href="${adminUrl('categories', { list })}">Cancel</a>` : ''}</p>
</form>`

  const table = html`
<table class="wp-list-table widefat striped">
  <thead><tr><th scope="col">Name</th><th scope="col">Description</th><th scope="col">Slug</th><th scope="col" class="num">Count</th></tr></thead>
  <tbody>${cats.length === 0 ? html`<tr class="no-items"><td colspan="4">No categories found.</td></tr>` : cats.map(c => html`<tr>
    <td><strong><a class="row-title" href="${adminUrl('categories', { list, edit: c.id })}">${'— '.repeat(c.depth)}${c.name}</a></strong>
      <div class="row-actions"><a href="${adminUrl('categories', { list, edit: c.id })}">Edit</a> |
        <form method="post" action="${adminUrl('categories', { list })}" class="inline">${HTML.csrfField()}<input type="hidden" name="id" value="${c.id}"><button type="submit" name="do" value="delete" class="${button({ intent: 'link', tone: 'danger' })}" data-confirm="Delete “${c.name}”?">Delete</button></form></div></td>
    <td>${c.description}</td><td>${c.slug}</td>
    <td class="num"><a href="${adminUrl('records', { list, cat: c.id })}">${c.count}</a></td>
  </tr>`)}</tbody>
</table>`

  const body = html`${await breadcrumb(list, 'Categories')}<div id="col-container"><div id="col-left">${formHtml}</div><div id="col-right">${table}</div></div>`
  return layout({ title: `Categories (${t!.title})`, current: 'node', node: list, body })
}
