// レコードの編集(WordPress の投稿編集画面と同じ配置)
//   中央: タイトル・パーマリンク・本文(クラシックエディタ)・汎用カラムの項目
//   右  : 「公開」の箱(下書き保存・プレビュー・公開/更新・状態・公開日時・リビジョン・ゴミ箱)と、カテゴリーのツリー
//   下  : 子のリストがあれば、子のレコードの一覧と「追加」
// ?id=レコード / ?list=リストかスカラ(新規。スカラは 1 件だけなので、あればそのレコードを開く)/ &owner=親のレコード(子のリスト)
import { html, request, redirect, HTML, uploads, type SafeHtml } from 'sitepress'
import { db } from '../../lib/db/index.ts'
import type { RecordInput, FieldDef, Block, SaveResult } from '../../lib/db/types.ts'
import { layout, adminUrl, flash, errorsList, fieldError, STATUS_LABEL, fmtDate, intParam, strParam, button, notice, breadcrumb } from '../lib/ui.ts'

interface FormState {
  id?: number
  list: number
  owner: number | null
  title: string
  slug: string
  status: 'draft' | 'publish'
  published_at: string
  bodyHtml: string
  fields: Record<string, string>
  categories: number[]
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** POST の値をレコードの入力にする。 */
function fromPost(list: number, owner: number | null, id: number | undefined, fields: FieldDef[]): RecordInput & { body: string } {
  const b = request.body
  const f: Record<string, string> = {}
  for (const d of fields) f[d.key] = d.input === 'checkbox' ? (b['f_' + d.key] === '1' ? '1' : '') : str(b['f_' + d.key])
  const cats = Array.isArray(b.categories) ? b.categories : []
  return {
    id, list_id: list, owner_id: owner, title: str(b.title), slug: str(b.slug), status: 'draft', published_at: str(b.published_at),
    body: str(b.body), fields: f, categories: cats,
  }
}

function blocksToHtml(blocks: Block[]): string {
  return blocks.map(b => b.html).join('\n')
}

/** datetime-local の値('YYYY-MM-DDTHH:MM')にする */
const toLocalInput = (s: string | null | undefined): string => (s ? s.slice(0, 16).replace(' ', 'T') : '')

export async function render() {
  const id = intParam(request.query.id) || undefined
  const existing = id ? await db.records.get(id) : null
  if (id && !existing) {
    flash('Record not found.', 'error')
    redirect(adminUrl(''))
  }
  if (existing && existing.status === 'trash') {
    flash('You cannot edit a record in the Trash. Restore it first.', 'error')
    redirect(adminUrl('records', { list: existing.list_id, post_status: 'trash' }))
  }
  const list = existing ? existing.list_id : intParam(request.query.list)
  const t = list ? await db.nodes.get(list) : null
  if (!t || t.kind === 'dir') redirect(adminUrl(''))
  const isScalar = t!.kind === 'scalar'
  if (isScalar && !existing) {
    const one = await db.scalar(list)
    if (one) redirect(adminUrl('edit', { id: one.id }))
  }
  const owner = existing ? existing.owner_id : intParam(request.query.owner) || null
  const ownerRec = owner ? await db.records.get(owner) : null
  if (t!.config.parent_list && !ownerRec) {
    flash('Records of a child list are added from the edit screen of the parent record.', 'error')
    redirect(adminUrl(''))
  }
  const fields = await db.fields.list(list)
  const backUrl = ownerRec ? adminUrl('edit', { id: ownerRec.id }) : isScalar ? adminUrl('dir', { id: t!.parent_id }) : adminUrl('records', { list })
  let errors: Record<string, string> = {}
  let state: FormState

  if (request.method === 'POST') {
    const action = strParam(request.body.do)
    if (action === 'trash' && existing) {
      await db.records.trash([existing.id])
      flash('1 item moved to the Trash.')
      redirect(backUrl, 303)
    }
    const input = fromPost(list, owner, existing?.id, fields)
    // 画像の項目にファイルが送られていれば、保存してその URL を値にする(#24)
    const uploadErrors: Record<string, string> = {}
    for (const d of fields.filter(x => x.input === 'image')) {
      const up = uploads.save('upload_' + d.key)
      if (up === null) continue
      if (up.ok) (input.fields as Record<string, string>)[d.key] = up.file.url
      else uploadErrors['fields.' + d.key] = up.error
    }
    const wasPublished = existing?.status === 'publish'
    input.status = action === 'publish' || (action === 'update' && wasPublished) ? 'publish' : 'draft'
    if (action === 'draft_revision' && wasPublished) {
      input.status = 'publish'
      input.asDraft = true
    }
    const res = Object.keys(uploadErrors).length ? ({ ok: false, errors: uploadErrors } as SaveResult) : await db.records.save(input)
    if (res.ok) {
      flash(
        input.asDraft ? 'Draft revision saved. The published content has not changed yet.'
        : input.status === 'publish' ? (wasPublished ? `${t!.title} updated.` : `${t!.title} published.`)
        : wasPublished ? `${t!.title} reverted to draft.` : 'Draft saved.'
      )
      redirect(adminUrl('edit', { id: res.id }), 303)
    }
    errors = res.errors
    // 入力し直してもらうため、送られた値を(本文はサニタイズしてから)画面に戻す
    const n = await db.records.normalize(input)
    state = {
      id: existing?.id, list, owner, title: input.title, slug: input.slug ?? '', status: existing?.status === 'publish' ? 'publish' : 'draft',
      published_at: str(input.published_at), bodyHtml: blocksToHtml(n.data.body),
      fields: input.fields as Record<string, string>, categories: (input.categories ?? []).map(Number),
    }
  } else {
    // 公開中のレコードの下書きの版を開く
    const draftRev = intParam(request.query.draft)
    const rev = draftRev && existing ? await db.revisions.get(draftRev) : null
    const src = rev && rev.record_id === existing!.id ? rev.data : existing
    const f: Record<string, string> = {}
    for (const d of fields) {
      const v = src ? (src.fields as Record<string, unknown>)[d.key] : undefined
      f[d.key] = v === null || v === undefined ? '' : String(v)
    }
    state = {
      id: existing?.id, list, owner, title: src?.title ?? '', slug: src?.slug ?? '',
      status: existing?.status === 'publish' ? 'publish' : 'draft',
      published_at: toLocalInput(existing?.published_at), bodyHtml: src ? blocksToHtml(src.body as Block[]) : '',
      fields: f,
      categories: src ? (rev ? ((src.categories ?? []) as (number | string)[]).map(Number) : existing!.categories.map(c => c.id)) : [],
    }
    if (rev) flash('You are editing a draft revision. Click “Update” to publish it.')
  }

  const isNew = !state.id
  const cats = isScalar ? [] : await db.categories.list(list)
  const title = isScalar ? t!.title : isNew ? `Add New ${t!.title}` : `Edit ${t!.title}`

  const maxUpload = `${Math.round((uploads.limit() / 1048576) * 10) / 10}MB`
  const fieldInput = (f: FieldDef): SafeHtml => {
    const name = 'f_' + f.key
    const v = state.fields[f.key] ?? ''
    const id = 'field-' + f.key
    switch (f.input) {
      case 'textarea': return html`<textarea id="${id}" name="${name}" rows="4">${v}</textarea>`
      case 'html': return html`<textarea id="${id}" name="${name}" rows="6" class="code">${v}</textarea><p class="description">You can write HTML (only safe tags are kept when saving).</p>`
      case 'number': return html`<input type="text" inputmode="decimal" id="${id}" name="${name}" value="${v}" class="small-text">`
      case 'date': return html`<input type="date" id="${id}" name="${name}" value="${v}">`
      case 'checkbox': return html`<label><input type="checkbox" id="${id}" name="${name}" value="1"${v === '1' ? html` checked` : ''}> ${f.label}</label>`
      case 'select': return html`<select id="${id}" name="${name}"><option value="">—</option>${f.options.map(o => html`<option value="${o.value}"${o.value === v ? html` selected` : ''}>${o.label}</option>`)}</select>`
      case 'radio': return html`<fieldset id="${id}">${f.options.map(o => html`<label><input type="radio" name="${name}" value="${o.value}"${o.value === v ? html` checked` : ''}> ${o.label}</label> `)}${f.required ? '' : html`<label><input type="radio" name="${name}" value=""${v === '' ? html` checked` : ''}> None</label>`}</fieldset>`
      case 'image': return html`${v ? html`<p class="image-preview"><img src="${v}" alt=""></p>` : ''}<input type="text" id="${id}" name="${name}" value="${v}" class="regular-text" placeholder="https://… or /path/to/image.jpg">
        <p><label>Or upload: <input type="file" name="upload_${f.key}" accept="image/jpeg,image/png,image/gif,image/webp"></label></p>
        <p class="description">JPEG, PNG, GIF or WebP, up to ${maxUpload}. Uploaded images are also listed in <a href="${adminUrl('media')}">Media</a>.</p>`
      default: return html`<input type="text" id="${id}" name="${name}" value="${v}" class="regular-text">`
    }
  }

  const fieldsBox = fields.length === 0 ? html`` : html`
<div class="postbox">
  <h2>${t!.title} Fields</h2>
  <div class="inside"><table class="form-table">${fields.map(f => html`<tr class="${errors['fields.' + f.key] ? 'form-invalid' : ''}">
    <th scope="row">${f.input === 'checkbox' ? '' : html`<label for="field-${f.key}">${f.label}${f.required ? html` <span class="required">*</span>` : ''}</label>`}</th>
    <td>${fieldInput(f)}${fieldError(errors, 'fields.' + f.key)}</td></tr>`)}</table>
    <p class="description">You can add or change fields in <a href="${adminUrl('fields', { list })}">Field Settings</a>.</p></div>
</div>`

  const editor = t!.config.has_body !== false ? html`
<div class="postarea${errors.body ? ' form-invalid' : ''}">
  <div class="editor" data-editor>
    <div class="editor-tabs" role="tablist">
      <button type="button" class="editor-tab" data-mode="visual" role="tab">Visual</button>
      <button type="button" class="editor-tab" data-mode="text" role="tab">Text</button>
    </div>
    <div class="editor-toolbar" hidden>
      <select data-block aria-label="Paragraph format"><option value="p">Paragraph</option><option value="h2">Heading 2</option><option value="h3">Heading 3</option><option value="h4">Heading 4</option><option value="pre">Preformatted</option><option value="blockquote">Quote</option></select>
      <button type="button" data-cmd="bold" title="Bold"><b>B</b></button>
      <button type="button" data-cmd="italic" title="Italic"><i>I</i></button>
      <button type="button" data-cmd="strikeThrough" title="Strikethrough"><s>abc</s></button>
      <button type="button" data-cmd="insertUnorderedList" title="Bulleted list">• List</button>
      <button type="button" data-cmd="insertOrderedList" title="Numbered list">1. List</button>
      <button type="button" data-cmd="createLink" title="Insert link">Link</button>
      <button type="button" data-cmd="unlink" title="Remove link">Unlink</button>
      <button type="button" data-cmd="insertImage" title="Insert image (URL)">Image</button>
      <button type="button" data-cmd="insertHorizontalRule" title="Horizontal line">―</button>
      <button type="button" data-cmd="removeFormat" title="Clear formatting">Clear</button>
    </div>
    <div class="editor-visual" contenteditable="true" hidden aria-label="Content (visual)"></div>
    <textarea name="body" class="editor-text" rows="20" aria-label="Content (HTML)">${state.bodyHtml}</textarea>
  </div>
  ${fieldError(errors, 'body')}
</div>` : html``

  const permalink = t!.config.url_prefix ? `/${t!.config.url_prefix}/` : '/'
  const isPublished = state.status === 'publish'
  const pending = existing?.pendingDraft
  const publishBox = html`
<div class="postbox" id="submitdiv">
  <h2>Publish</h2>
  <div class="inside">
    <div class="minor-publishing-actions">
      ${isPublished ? html`<button type="submit" name="do" value="draft_revision" class="${button()}">Save Draft</button>` : html`<button type="submit" name="do" value="draft" class="${button()}">Save Draft</button>`}
      <button type="submit" class="${button()}" formaction="${adminUrl('preview', { list, owner: owner ?? undefined, id: state.id })}" formtarget="_blank">${isPublished ? 'Preview Changes' : 'Preview'}</button>
    </div>
    <div class="misc-pub">
      <p>Status: <strong>${STATUS_LABEL[state.status]}</strong>${isPublished ? html` <button type="submit" name="do" value="draft" class="${button({ intent: 'link' })}">Switch to Draft</button>` : ''}</p>
      <p><label for="published_at">Publish date:</label><br><input type="datetime-local" id="published_at" name="published_at" value="${state.published_at}"><br><span class="description">Leave blank to use the time of publishing.</span></p>
      ${fieldError(errors, 'published_at')}
      ${existing && existing.revisionCount ? html`<p>Revisions: <strong>${existing.revisionCount}</strong> <a href="${adminUrl('revisions', { id: existing.id })}">Browse</a></p>` : ''}
      ${existing ? html`<p class="description">Last modified: ${fmtDate(existing.updated_at)}</p>` : ''}
    </div>
    <div class="major-publishing-actions">
      ${existing ? html`<button type="submit" name="do" value="trash" class="${button({ intent: 'link', tone: 'danger' })}" data-confirm="Move this item to the Trash?">Move to Trash</button>` : html`<span></span>`}
      <button type="submit" name="do" value="${isPublished ? 'update' : 'publish'}" class="${button({ intent: 'primary' })}">${isPublished ? 'Update' : 'Publish'}</button>
    </div>
  </div>
</div>`

  const catBox = isScalar ? html`` : html`
<div class="postbox">
  <h2>Categories</h2>
  <div class="inside">
    ${cats.length === 0
      ? html`<p class="description">No categories yet.</p>`
      : html`<ul class="categorychecklist">${cats.map(c => html`<li style="margin-left:${c.depth * 1.2}em"><label><input type="checkbox" name="categories[]" value="${c.id}"${state.categories.includes(c.id) ? html` checked` : ''}> ${c.name}</label></li>`)}</ul>`}
    ${fieldError(errors, 'categories')}
    <p><a href="${adminUrl('categories', { list })}">+ Manage Categories</a></p>
  </div>
</div>`

  const body = html`
${errorsList(errors)}
${pending && request.method === 'GET' && !intParam(request.query.draft) ? html`<div class="${notice({ kind: 'warning' })}"><p>There is an unpublished draft revision saved on ${fmtDate(pending.created_at)}. <a href="${adminUrl('edit', { id: state.id, draft: pending.id })}">Open the draft revision</a></p></div>` : ''}
<form method="post" action="${adminUrl('edit', { id: state.id, list: isNew ? list : undefined, owner: isNew && owner ? owner : undefined })}" id="post" enctype="multipart/form-data" novalidate>
  ${HTML.csrfField()}
  <div id="poststuff">
    <div id="post-body-content">
      <div id="titlewrap${errors.title ? '' : ''}">
        <label class="screen-reader-text" for="title">Add title</label>
        <input type="text" name="title" id="title" value="${state.title}" placeholder="Add title" autocomplete="off" maxlength="200">
        ${fieldError(errors, 'title')}
      </div>
      <div id="edit-slug-box">
        <label for="slug">Permalink:</label> <span class="permalink-base">${permalink}</span><input type="text" id="slug" name="slug" value="${state.slug}" placeholder="${isNew ? '(automatic)' : ''}" pattern="[A-Za-z0-9_\\-]{1,64}" class="slug">
        ${fieldError(errors, 'slug')}
      </div>
      ${editor}
      ${fieldsBox}
    </div>
    <div id="postbox-container-1">
      ${publishBox}
      ${catBox}
    </div>
  </div>
</form>`

  return layout({
    title, current: 'node', node: list, wide: true, body: html`${await breadcrumb(list, isScalar ? '' : isNew ? 'Add New' : state.title || '(no title)')}${ownerRec ? html`<p>Parent record: <a href="${adminUrl('edit', { id: ownerRec.id })}">${ownerRec.title || '(no title)'}</a></p>` : ''}${body}${await childrenBox(list, state.id)}`,
    action: isNew || isScalar || t!.config.parent_list ? undefined : { label: 'Add New', href: adminUrl('edit', { list }) },
  })
}

/** 子のリストのレコードの一覧と「追加」 */
async function childrenBox(list: number, id: number | undefined): Promise<SafeHtml> {
  if (!id) return html``
  const kids = await db.nodes.childLists(list)
  if (kids.length === 0) return html``
  const boxes = await Promise.all(kids.map(async k => {
    const res = await db.records.find({ list: k.id, owner: id, limit: 50, order: { sort: 'asc', id: 'asc' } })
    return html`
<div class="postbox">
  <h2>${k.title} (${res.total}) <a class="${button({ size: 'sm' })}" href="${adminUrl('edit', { list: k.id, owner: id })}">Add</a></h2>
  <div class="inside">${res.items.length === 0 ? html`<p class="description">None yet.</p>` : html`<ul>${res.items.map(r => html`<li><a href="${adminUrl('edit', { id: r.id })}">${r.title || '(no title)'}</a> <span class="post-state">${STATUS_LABEL[r.status]}</span></li>`)}</ul>`}
  ${res.total > 50 ? html`<p><a href="${adminUrl('records', { list: k.id, owner: id })}">View all</a></p>` : ''}</div>
</div>`
  }))
  return html`<div class="child-lists">${boxes}</div>`
}
