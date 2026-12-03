/** sitepress の DB の型(SITEPRESS.md 4 章)。 */

export type Kind = 'dir' | 'list' | 'scalar' | 'item'
export type RecordStatus = 'draft' | 'publish' | 'trash'
export type FieldInput = 'text' | 'textarea' | 'number' | 'date' | 'select' | 'radio' | 'checkbox' | 'image' | 'html'
/** 汎用カラムの値(TS に返すとき)。数値の項目は number、チェックボックスは 1 / 0、ほかは文字列 */
export type FieldValue = string | number | null

export interface Block { type: 'classic'; html: string }

/** ディレクトリ・リスト・スカラの設定(records.config) */
export interface NodeConfig {
  /** リスト: 公開ページの URL の先頭 */
  url_prefix?: string
  /** リスト・スカラ: 本文を使うか(既定は使う) */
  has_body?: boolean
  /** 子のリスト: 親のリストの id(このリストのレコードは、親のリストのレコードを owner_id で指す) */
  parent_list?: number | null
}

/** ディレクトリ(最上位は仮想データベース)・リスト・スカラ */
export interface NodeDef {
  id: number
  kind: 'dir' | 'list' | 'scalar'
  parent_id: number
  vdb_id: number
  slug: string
  title: string
  sort: number
  config: NodeConfig
  /** 'kyoto/shops' の形のパス */
  path: string
}

export interface FieldDef {
  list_id: number
  col: string
  key: string
  label: string
  input: FieldInput
  required: boolean
  options: { value: string; label: string }[]
  list_show: boolean
  searchable: boolean
  sort: number
}

export interface CategoryDef {
  id: number
  list_id: number
  parent_id: number
  slug: string
  name: string
  description: string
  path: string
  depth: number
  sort: number
  /** ゴミ箱以外のレコードの件数 */
  count: number
}

export interface RecordItem {
  id: number
  list_id: number
  owner_id: number | null
  slug: string
  title: string
  status: RecordStatus
  sort: number
  created_at: string
  updated_at: string
  published_at: string | null
  /** 汎用カラムの値(項目の key で引く) */
  fields: Record<string, FieldValue>
  categories: { id: number; name: string; slug: string }[]
}

export interface RecordFull extends RecordItem {
  body: Block[]
  /** 公開中のレコードに、反映していない下書きの版があればその版(管理画面だけ) */
  pendingDraft?: { id: number; created_at: string } | null
  revisionCount?: number
}

export interface RecordInput {
  id?: number
  /** レコードを入れるリスト(またはスカラ)の id */
  list_id: number
  /** 子のリストのレコード: 親のレコードの id */
  owner_id?: number | null
  title: string
  slug?: string
  status: 'draft' | 'publish'
  published_at?: string | null
  body?: Block[] | string
  fields?: Record<string, string | number | boolean | null>
  categories?: (number | string)[]
  /** 公開中のレコードを、反映せずに下書きの版として保存する */
  asDraft?: boolean
}

export interface Normalized {
  list_id: number
  owner_id: number | null
  title: string
  slug: string
  status: 'draft' | 'publish'
  published_at: string | null
  body: Block[]
  body_text: string
  /** 保存する形(文字列か null) */
  fields: Record<string, string | null>
  categories: number[]
}

export interface SaveResult { ok: boolean; errors: Record<string, string>; id?: number; revision?: number; col?: string }

export interface Revision { id: number; record_id: number; kind: 'published' | 'saved' | 'draft'; created_at: string }
export interface RevisionFull extends Revision { data: Normalized }

export type Cond = FieldValue | { eq?: FieldValue; ne?: FieldValue; lt?: FieldValue; le?: FieldValue; gt?: FieldValue; ge?: FieldValue; like?: string }

export interface FindOptions {
  /** リストのパス('kyoto/shops')か id */
  list: string | number
  /** 'all' はゴミ箱以外。公開側では常に 'publish' */
  status?: RecordStatus | 'all'
  search?: string
  /** カテゴリーの id。子孫のカテゴリーも含む */
  category?: number
  /** 子のリスト: 親のレコードの id */
  owner?: number
  /** 項目の key か、固定の列(id・slug・title・status・sort・created_at・updated_at・published_at)。汎用カラムは文字として比べる */
  where?: Record<string, Cond>
  order?: Record<string, 'asc' | 'desc'>
  limit?: number
  offset?: number
}

export interface FindResult {
  items: RecordItem[]
  total: number
  counts: Record<'all' | RecordStatus, number>
}
