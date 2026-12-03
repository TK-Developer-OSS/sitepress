// 項目の設定(ラベルの表)。リスト・スカラごとに、汎用カラム f001〜f100 を何の項目として見せるかを決める
import { html, request, redirect, HTML } from 'sitepress'
import { db } from '../../lib/db/index.ts'
import type { FieldDef, FieldInput } from '../../lib/db/types.ts'
import { layout, adminUrl, flash, errorsList, fieldError, intParam, strParam, button, breadcrumb } from '../lib/ui.ts'

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

const INPUT_LABEL: Record<FieldInput, string> = {
  text: 'Text', textarea: 'Text area', number: 'Number', date: 'Date', select: 'Select', radio: 'Radio buttons',
  checkbox: 'Checkbox', image: 'Image (URL)', html: 'HTML',
}

export async function render() {
  const list = intParam(request.query.list)
  const t = list ? await db.nodes.get(list) : null
  if (!t || t.kind === 'dir') redirect(adminUrl(''))
  const editCol = strParam(request.query.edit)
  let errors: Record<string, string> = {}
  let form: Partial<FieldDef> & { optionsText?: string } = { input: 'text' }

  if (request.method === 'POST') {
    const b = request.body
    if (str(b.do) === 'delete') {
      const res = await db.fields.delete(list, str(b.col))
      flash(res.ok ? 'Field deleted (its values were removed as well).' : 'Could not delete the field.', res.ok ? 'success' : 'error')
      redirect(adminUrl('fields', { list }), 303)
    }
    form = {
      col: editCol || undefined, key: str(b.key), label: str(b.label), input: str(b.input) as FieldInput,
      required: b.required === '1', list_show: b.list_show === '1', searchable: b.searchable === '1',
      sort: Number(str(b.sort) || 0), optionsText: str(b.options),
    }
    const res = await db.fields.save(list, { ...form, options: form.optionsText })
    if (res.ok) {
      flash(editCol ? 'Field updated.' : `Field added (assigned to column ${res.col}).`)
      redirect(adminUrl('fields', { list }), 303)
    }
    errors = res.errors
  }

  const fields = await db.fields.list(list)
  const editing = editCol ? fields.find(f => f.col === editCol) : undefined
  if (editCol && !editing) redirect(adminUrl('fields', { list }))
  if (request.method === 'GET' && editing) {
    form = { ...editing, optionsText: editing.options.map(o => (o.value === o.label ? o.value : `${o.value}:${o.label}`)).join('\n') }
  }

  const inputs = Object.keys(INPUT_LABEL) as FieldInput[]
  const formHtml = html`
<form method="post" action="${adminUrl('fields', { list, edit: editCol || undefined })}">
  ${HTML.csrfField()}
  <h2>${editing ? `Edit “${editing.label}” (${editing.col})` : 'Add Field'}</h2>
  ${errorsList(errors)}
  <div class="form-field"><label for="label">Label</label><input id="label" name="label" type="text" value="${form.label ?? ''}" maxlength="50" required>${fieldError(errors, 'label')}<p class="description">Shown in the admin. Example: Price</p></div>
  <div class="form-field"><label for="key">Key (lowercase)</label><input id="key" name="key" type="text" value="${form.key ?? ''}" maxlength="32" required>${fieldError(errors, 'key')}<p class="description">Used in code. Example: price</p></div>
  <div class="form-field"><label for="input">Input type</label><select id="input" name="input">${inputs.map(i => html`<option value="${i}"${form.input === i ? html` selected` : ''}>${INPUT_LABEL[i]}</option>`)}</select>${fieldError(errors, 'input')}${editing ? html`<p class="description warning">Changing the type removes the values stored in this field.</p>` : ''}</div>
  <div class="form-field"><label for="options">Choices (for “Select” and “Radio buttons”)</label><textarea id="options" name="options" rows="4" placeholder="One per line. You can write value:label">${form.optionsText ?? ''}</textarea>${fieldError(errors, 'options')}</div>
  <div class="form-field">
    <label><input type="checkbox" name="required" value="1"${form.required ? html` checked` : ''}> Required</label>
    <label><input type="checkbox" name="list_show" value="1"${form.list_show ? html` checked` : ''}> Show in list</label>
    <label><input type="checkbox" name="searchable" value="1"${form.searchable ? html` checked` : ''}> Searchable (no index is created for now; Select, Radio and Checkbox fields become search filters)</label>
  </div>
  <div class="form-field"><label for="sort">Order</label><input id="sort" name="sort" type="number" value="${form.sort ?? 0}" class="small-text"></div>
  <p class="submit"><button type="submit" class="${button({ intent: 'primary' })}">${editing ? 'Update' : 'Add Field'}</button>${editing ? html` <a href="${adminUrl('fields', { list })}">Cancel</a>` : ''}</p>
</form>`

  const table = html`
<p class="description">Columns used: ${fields.length} / 100</p>
<table class="wp-list-table widefat striped">
  <thead><tr><th scope="col">Label</th><th scope="col">Key</th><th scope="col">Type</th><th scope="col">Column</th><th scope="col">Options</th></tr></thead>
  <tbody>${fields.length === 0 ? html`<tr class="no-items"><td colspan="5">No fields yet.</td></tr>` : fields.map(f => html`<tr>
    <td><strong><a class="row-title" href="${adminUrl('fields', { list, edit: f.col })}">${f.label}</a></strong>
      <div class="row-actions"><a href="${adminUrl('fields', { list, edit: f.col })}">Edit</a> |
        <form method="post" action="${adminUrl('fields', { list })}" class="inline">${HTML.csrfField()}<input type="hidden" name="col" value="${f.col}"><button type="submit" name="do" value="delete" class="${button({ intent: 'link', tone: 'danger' })}" data-confirm="Delete “${f.label}”? Its values will be removed from all records.">Delete</button></form></div></td>
    <td><code>${f.key}</code></td><td>${INPUT_LABEL[f.input]}</td><td><code>${f.col}</code></td>
    <td>${[f.required ? 'Required' : '', f.list_show ? 'List' : '', f.searchable ? 'Search' : ''].filter(Boolean).join(', ')}</td>
  </tr>`)}</tbody>
</table>`

  const body = html`${await breadcrumb(list, 'Field Settings')}<div id="col-container"><div id="col-left">${formHtml}</div><div id="col-right">${table}</div></div>`
  return layout({ title: `Field Settings (${t!.title})`, current: 'node', node: list, body })
}
