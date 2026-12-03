// リビジョン(版の履歴)。版を選ぶと今の内容との違いを見せ、その版に戻せる
import { html, request, redirect, HTML, type SafeHtml } from 'sitepress'
import { db } from '../../lib/db/index.ts'
import type { Block } from '../../lib/db/types.ts'
import { layout, adminUrl, flash, intParam, fmtDate, button } from '../lib/ui.ts'

const KIND_LABEL: Record<string, string> = { published: 'Published', saved: 'Saved', draft: 'Draft revision' }

/** 行単位の差分(最長共通部分列)。行数が多いときは打ち切る。 */
function diffLines(a: string[], b: string[]): { op: ' ' | '-' | '+'; text: string }[] {
  if (a.length * b.length > 250000) {
    return [...a.map(text => ({ op: '-' as const, text })), ...b.map(text => ({ op: '+' as const, text }))]
  }
  const n = a.length, m = b.length
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const out: { op: ' ' | '-' | '+'; text: string }[] = []
  let i = 0, j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ op: ' ', text: a[i] }); i++; j++ }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ op: '-', text: a[i++] })
    else out.push({ op: '+', text: b[j++] })
  }
  while (i < n) out.push({ op: '-', text: a[i++] })
  while (j < m) out.push({ op: '+', text: b[j++] })
  return out
}

function asLines(title: string, body: Block[], fields: Record<string, unknown>, labels: Record<string, string>): string[] {
  const lines = [`Title: ${title}`]
  for (const b of body) for (const l of b.html.replace(/>\s*</g, '>\n<').split('\n')) if (l.trim()) lines.push(l)
  for (const [k, v] of Object.entries(fields)) lines.push(`${labels[k] ?? k}: ${v === null || v === undefined ? '' : String(v)}`)
  return lines
}

export async function render() {
  const id = intParam(request.query.id)
  const rec = id ? await db.records.get(id) : null
  if (!rec) redirect(adminUrl(''))

  if (request.method === 'POST') {
    const revId = intParam(request.body.revision as string)
    const res = await db.revisions.restore(revId)
    flash(res.ok ? 'Restored the selected revision (saved as a new revision).' : 'Could not restore the revision.', res.ok ? 'success' : 'error')
    redirect(adminUrl('edit', { id: rec!.id }), 303)
  }

  const list = await db.revisions.list(rec!.id)
  const selId = intParam(request.query.rev) || (list[1]?.id ?? list[0]?.id ?? 0)
  const sel = selId ? await db.revisions.get(selId) : null
  const labels = Object.fromEntries((await db.fields.list(rec!.list_id)).map(f => [f.key, f.label]))

  let compare: SafeHtml = html``
  if (sel && sel.record_id === rec!.id) {
    const d = diffLines(
      asLines(sel.data.title, sel.data.body, sel.data.fields ?? {}, labels),
      asLines(rec!.title, rec!.body, rec!.fields, labels),
    )
    compare = html`
<div class="postbox">
  <h2>Differences between the revision from ${fmtDate(sel.created_at)} (${KIND_LABEL[sel.kind] ?? sel.kind}) and the current content</h2>
  <div class="inside">
    <p class="description"><span class="diff-del">− Only in the selected revision</span> <span class="diff-add">+ Only in the current content</span></p>
    <pre class="diff">${d.map(x => html`<span class="${x.op === '-' ? 'diff-del' : x.op === '+' ? 'diff-add' : ''}">${x.op} ${x.text}\n</span>`)}</pre>
    <form method="post" action="${adminUrl('revisions', { id: rec!.id })}">
      ${HTML.csrfField()}
      <input type="hidden" name="revision" value="${sel.id}">
      <a class="${button()}" href="${adminUrl('preview', { rev: sel.id })}" target="_blank" rel="noopener">Preview This Revision</a>
      <button type="submit" class="${button({ intent: 'primary' })}" data-confirm="Restore this revision? (The current content is kept as a revision.)">Restore This Revision</button>
    </form>
  </div>
</div>`
  }

  const body = html`
<p><a href="${adminUrl('edit', { id: rec!.id })}">← Back to editing “${rec!.title || '(no title)'}”</a></p>
<table class="wp-list-table widefat striped">
  <thead><tr><th scope="col">Date</th><th scope="col">Type</th><th scope="col"></th></tr></thead>
  <tbody>${list.map((r, i) => html`<tr class="${r.id === selId ? 'selected' : ''}">
    <td>${fmtDate(r.created_at)}${i === 0 ? html` <span class="post-state">Latest</span>` : ''}</td>
    <td>${KIND_LABEL[r.kind] ?? r.kind}</td>
    <td>${r.id === selId ? html`<strong>Comparing</strong>` : html`<a href="${adminUrl('revisions', { id: rec!.id, rev: r.id })}">Compare with current</a>`}</td>
  </tr>`)}</tbody>
</table>
${compare}`
  return layout({ title: `Revisions: ${rec!.title || '(no title)'}`, current: 'node', node: rec!.list_id, body })
}
