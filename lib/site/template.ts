/**
 * 記事の本文に書いたテンプレートに、DB の値を差し込む(詳細ページ・検索ページの記事。WordPress の検索サイトの作り方と同じ考え方)。
 *
 * 書き方(Mustache の一部):
 *   {{title}} {{slug}} {{published_at}} {{url}}   レコードの値(エスケープして入れる)
 *   {{fields.rank}} {{fields.excerpt}} …           項目の値(エスケープして入れる)。選択肢・ラジオボタンは選択肢の表示名、チェックボックスは Yes か空
 *   {{body}}                                       本文(サニタイズした HTML のまま入れる)。HTML の項目({{fields.x}} で input が html)も同じ
 *   {{#fields.image}}…{{/fields.image}}            値があるときだけ出す
 *   {{^fields.image}}…{{/fields.image}}            値が無いときだけ出す
 *   {{#items}}…{{/items}}                          一覧(検索ページの結果)。中では 1 件ずつのレコードの名前が使える。{{^items}}…{{/items}} は 0 件のとき
 *   {{search_form}} {{pager}}                      コードで作る部品(検索フォーム・ページ送り)。サニタイズの後に差し込む
 * 知らない名前は空になる。テンプレート自体も本文として保存時にサニタイズ済みで、差し込んだ後にもう一度サニタイズする。
 * 差し込みは 1 回の走査で行う(差し込んだ値の中の {{…}} は展開しない)。
 */
import { HTML, escapeHtml, type SafeHtml } from 'sitepress'
import type { Block, FieldDef, RecordItem } from '../db/types.ts'

const NAME = '[a-z_][a-z0-9_]*(?:\\.[a-z_][a-z0-9_]*)?'
// 1. {{#名前}}…{{/名前}}・{{^名前}}…{{/名前}}  2. {{名前}}
const TOKEN = new RegExp(`\\{\\{([#^])(${NAME})\\}\\}([\\s\\S]*?)\\{\\{/\\2\\}\\}|\\{\\{(${NAME})\\}\\}`, 'g')
const MAX_DEPTH = 10

/** 値の入れ方。text はエスケープ、html はサニタイズした HTML、slot はコードで作った部品(<sp-slot> にしてサニタイズの後に入れる) */
export type ValueKind = 'text' | 'html' | 'slot'

/** テンプレートの名前を引く先。知らない名前は undefined を返す(親に聞く) */
export interface Scope {
  value(name: string): [string, ValueKind] | undefined
  list?(name: string): Scope[] | undefined
  parent?: Scope
}

function valueOf(s: Scope | undefined, name: string): [string, ValueKind] {
  for (; s; s = s.parent) {
    const v = s.value(name)
    if (v !== undefined) return v
  }
  return ['', 'text']
}

function listOf(s: Scope | undefined, name: string): Scope[] | undefined {
  for (; s; s = s.parent) {
    const v = s.list?.(name)
    if (v !== undefined) return v
  }
  return undefined
}

function has(s: Scope, name: string): boolean {
  const items = listOf(s, name)
  if (items) return items.length > 0
  const [v] = valueOf(s, name)
  return v !== '' && v !== '0'
}

function expand(tpl: string, scope: Scope, depth: number): string {
  if (depth > MAX_DEPTH) return ''
  return tpl.replace(TOKEN, (_m: string, kind: string, sec: string, inner: string, name: string) => {
    if (sec) {
      const items = listOf(scope, sec)
      if (items && kind === '#') return items.map(s => expand(inner, s, depth + 1)).join('')
      return (kind === '#') === has(scope, sec) ? expand(inner, scope, depth + 1) : ''
    }
    const [v, k] = valueOf(scope, name)
    // 引用符なし: 属性の値の中に書かれても属性を閉じない(そこでは文字のまま。名前は英小文字・数字・_ だけ)
    if (k === 'slot') return `<sp-slot name=${name}></sp-slot>`
    return k === 'html' ? HTML.clean(v) : escapeHtml(v)
  })
}

/** テンプレートを展開して、安全な HTML にする。slots は {{名前}} で値の種類が slot のものに入れる部品 */
export function render(template: string, scope: Scope, slots: Record<string, SafeHtml> = {}): SafeHtml {
  return HTML.sanitize(expand(template, scope, 0), slots)
}

/** 項目の値を、テンプレートに入れる形にする */
function fieldText(f: FieldDef | undefined, v: unknown): [string, ValueKind] {
  if (v === null || v === undefined) return ['', 'text']
  switch (f?.input) {
    case 'html': return [String(v), 'html']
    case 'checkbox': return [v === 1 || v === '1' ? 'Yes' : '', 'text']
    case 'select':
    case 'radio': return [f.options.find(o => o.value === v)?.label ?? String(v), 'text']
    default: return [String(v), 'text']
  }
}

/** レコード 1 件の名前(title・slug・published_at・url・body・fields.x) */
export function recordScope(rec: RecordItem & { body?: Block[] }, fields: FieldDef[], url: string, parent?: Scope): Scope {
  const defs = new Map(fields.map(f => [f.key, f] as [string, FieldDef]))
  const vals = new Map(Object.entries(rec.fields))
  return {
    parent,
    value(name) {
      if (name === 'body') return [rec.body ? blocksHtml(rec.body) : '', 'html']
      if (name === 'title') return [rec.title, 'text']
      if (name === 'slug') return [rec.slug, 'text']
      if (name === 'published_at') return [rec.published_at ?? '', 'text']
      if (name === 'url') return [url, 'text']
      if (name.startsWith('fields.')) {
        const key = name.slice(7)
        return fieldText(defs.get(key), vals.get(key))
      }
      return undefined
    },
  }
}

/** 名前と値の表から作る(ページ全体の値: 件数・検索語・部品など) */
export function valuesScope(values: Record<string, [string, ValueKind]>, lists: Record<string, Scope[]> = {}, parent?: Scope): Scope {
  const v = new Map(Object.entries(values))
  const l = new Map(Object.entries(lists))
  return { parent, value: name => v.get(name), list: name => l.get(name) }
}

export function blocksHtml(blocks: Block[]): string {
  return blocks.map(b => b.html).join('\n')
}

/** 詳細ページ: テンプレート(本文の HTML)にレコード 1 件を差し込んで、安全な HTML にする */
export function renderTemplate(template: string, rec: RecordItem & { body?: Block[] }, fields: FieldDef[], url = ''): SafeHtml {
  return render(template, recordScope(rec, fields, url))
}
