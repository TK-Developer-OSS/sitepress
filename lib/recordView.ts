/**
 * レコード 1 件の表示。管理画面のプレビューと、公開側の表示(#23)で同じものを使う。
 * 本文・HTML の項目は表示のたびに HTML.sanitize を通す(保存時にもサニタイズ済みだが、念のため二重にかける)。
 */
import { html, HTML, type SafeHtml } from 'sitepress'
import type { Block, FieldDef, NodeDef } from './db/types.ts'

export interface ViewData {
  title: string
  body: Block[]
  fields: Record<string, unknown>
  categories: { name: string }[]
  published_at?: string | null
}

export function renderBlocks(blocks: Block[]): SafeHtml {
  return html`${blocks.map(b => (b.type === 'classic' ? HTML.sanitize(b.html) : html``))}`
}

function fieldValue(f: FieldDef, v: unknown): SafeHtml | string {
  if (v === null || v === undefined || v === '') return ''
  switch (f.input) {
    case 'html': return HTML.sanitize(String(v))
    case 'checkbox': return v === 1 || v === '1' ? 'Yes' : 'No'
    case 'select':
    case 'radio': return f.options.find(o => o.value === v)?.label ?? String(v)
    case 'image': return html`<img src="${String(v)}" alt="">`
    case 'textarea': return html`${String(v).split('\n').map((line, i) => html`${i ? html`<br>` : ''}${line}`)}`
    default: return String(v)
  }
}

export function renderRecord(r: ViewData, t: NodeDef, fields: FieldDef[], banner: SafeHtml | '' = ''): SafeHtml {
  const shown = fields.filter(f => !(r.fields[f.key] === null || r.fields[f.key] === undefined || r.fields[f.key] === ''))
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${r.title || '(no title)'}</title>
<style>
  body { font-family: system-ui, sans-serif; line-height: 1.8; color: #222; margin: 0; }
  .preview-banner { background: #fff8e5; border-bottom: 1px solid #dba617; padding: .5rem 1rem; font-size: .9rem; }
  article { max-width: 46rem; margin: 2rem auto; padding: 0 1rem; }
  .meta { color: #666; font-size: .9rem; }
  img { max-width: 100%; height: auto; }
  dl.fields { display: grid; grid-template-columns: max-content 1fr; gap: .25rem 1rem; border-top: 1px solid #ddd; padding-top: 1rem; }
  dl.fields dt { font-weight: 600; }
  blockquote { border-left: 4px solid #ccc; margin-left: 0; padding-left: 1rem; color: #555; }
  pre { background: #f6f7f7; padding: 1rem; overflow-x: auto; }
</style>
</head>
<body>
${banner}
<article>
  <h1>${r.title || '(no title)'}</h1>
  <p class="meta">${t.title}${r.published_at ? html` — ${r.published_at.slice(0, 16)}` : ''}${r.categories.length ? html` — ${r.categories.map(c => c.name).join(', ')}` : ''}</p>
  <div class="entry-content">${renderBlocks(r.body)}</div>
  ${shown.length ? html`<dl class="fields">${shown.map(f => html`<dt>${f.label}</dt><dd>${fieldValue(f, r.fields[f.key])}</dd>`)}</dl>` : ''}
</article>
</body>
</html>`
}
