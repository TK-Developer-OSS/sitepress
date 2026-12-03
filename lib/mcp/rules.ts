/**
 * AI(MCP)の入口のルール。管理画面の AI Access で設定し、すべての鍵に同じルールを当てる(TK 指示 2026-12-03: 鍵は今は分けない)。
 * 値は options 表の mcp_rules(JSON)。無い項目は安全側の既定値。
 */
import { db } from '../db/index.ts'

export interface McpRules {
  /** 入口を使えるか(切ると、鍵があっても 403) */
  enabled: boolean
  /** 公開まで許すか。偽なら、新しいレコードは下書き、公開中のレコードへの変更は「反映していない下書きの版」として残す(人が管理画面で公開する) */
  publish: boolean
  /** ゴミ箱へ移すことを許すか(完全な削除はどのルールでもできない) */
  trash: boolean
  /** カテゴリーの追加・変更を許すか */
  categories: boolean
  /** 画像のアップロードを許すか */
  uploads: boolean
  /** 構造(ディレクトリ・リスト・スカラ・項目)の追加・変更を許すか */
  structure: boolean
}

// 公開は既定で許す(TK 指示 2026-12-04: AI で公開できないとリモートでメンテナンスできない)
export const DEFAULT_RULES: McpRules = { enabled: true, publish: true, trash: false, categories: true, uploads: true, structure: false }

export const RULE_LABELS: [keyof McpRules, string, string][] = [
  ['enabled', 'Allow AI access', 'Turn off to reject every request to the AI endpoint, even with a valid key.'],
  ['publish', 'Allow publishing', 'On by default so the site can be maintained remotely. Off: new records are saved as drafts, and changes to published records are kept as an unpublished draft revision for a person to review and publish.'],
  ['trash', 'Allow moving records to the Trash', 'Records are never deleted permanently through the AI endpoint.'],
  ['categories', 'Allow adding and editing categories', ''],
  ['uploads', 'Allow image uploads', 'The same checks as the Media screen (type by content, size limits, metadata removal).'],
  ['structure', 'Allow changing the structure', 'Create directories, lists and scalars, and add or change fields.'],
]

export async function getRules(): Promise<McpRules> {
  const saved = await db.options.get<Record<string, unknown>>('mcp_rules', {})
  const out = { ...DEFAULT_RULES }
  for (const [k] of RULE_LABELS) if (typeof saved[k] === 'boolean') out[k] = saved[k] as boolean
  return out
}

export async function saveRules(r: McpRules): Promise<void> {
  const out: Record<string, boolean> = {}
  for (const [k] of RULE_LABELS) out[k] = r[k] === true
  await db.options.set('mcp_rules', out)
}
