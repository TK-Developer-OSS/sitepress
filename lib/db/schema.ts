/**
 * sitepress の DB の表の定義(SITEPRESS.md 4 章)。NodePHP の DB ドライバ(nodephp:db)に TS のオブジェクトで渡す。
 * 表を作るのは db push のコマンド(このスキーマを db-schema.ts で Prisma の書式に書き出してから実行する。README を参照)。
 *
 * - records: ディレクトリ・リスト・スカラ・レコードを全部入れる 1 つの表。汎用カラム f001〜f100 は全部文字の列(TK 決定 2026-12-02)。
 * - 日時は日本時間の 'YYYY-MM-DD HH:MM:SS' の文字列。config・body は JSON の文字列。
 * - 検索対象の項目への索引は当面作らない(TK 決定 2026-12-02)。
 */
import { datasource } from './config.ts'

export const COLS = 100

/** 'f001' 〜 'f100' */
export function col(i: number): string {
  return 'f' + String(i).padStart(3, '0')
}

const recordFields: Record<string, string> = {
  id: 'Int @id @default(autoincrement())',
  kind: 'String',
  parent_id: 'Int @default(0)',
  vdb_id: 'Int @default(0)',
  owner_id: 'Int?',
  slug: 'String',
  title: "String @default(\"\")",
  body: "String @default(\"[]\")",
  body_text: "String @default(\"\")",
  status: "String @default(\"draft\")",
  sort: 'Int @default(0)',
  config: "String @default(\"\")",
  created_at: 'String',
  updated_at: 'String',
  published_at: 'String?',
  created_by: 'Int?',
}
for (let i = 1; i <= COLS; i++) recordFields[col(i)] = 'String?'
recordFields.fieldDefs = 'Field[]'
recordFields.categoryDefs = 'Category[]'
recordFields.recordCategories = 'RecordCategory[]'
recordFields.revisions = 'Revision[]'
recordFields['@@unique'] = '[parent_id, slug]'
recordFields['@@map'] = '"records"'

export const schema = {
  datasource,
  models: {
    Record: recordFields,
    Field: {
      list_id: 'Int',
      list: 'Record @relation(fields: [list_id], references: [id], onDelete: Cascade)',
      col: 'String',
      key: 'String',
      label: 'String',
      input: 'String',
      required: 'Boolean @default(false)',
      options: "String @default(\"[]\")",
      list_show: 'Boolean @default(false)',
      searchable: 'Boolean @default(false)',
      sort: 'Int @default(0)',
      '@@id': '[list_id, col]',
      '@@unique': '[list_id, key]',
      '@@map': '"fields"',
    },
    Category: {
      id: 'Int @id @default(autoincrement())',
      list_id: 'Int',
      list: 'Record @relation(fields: [list_id], references: [id], onDelete: Cascade)',
      parent_id: 'Int @default(0)',
      slug: 'String',
      name: 'String',
      description: "String @default(\"\")",
      path: "String @default(\"\")",
      depth: 'Int @default(0)',
      sort: 'Int @default(0)',
      recordCategories: 'RecordCategory[]',
      '@@unique': '[list_id, slug]',
      '@@map': '"categories"',
    },
    RecordCategory: {
      record_id: 'Int',
      record: 'Record @relation(fields: [record_id], references: [id], onDelete: Cascade)',
      category_id: 'Int',
      category: 'Category @relation(fields: [category_id], references: [id], onDelete: Cascade)',
      '@@id': '[record_id, category_id]',
      '@@index': '[category_id]',
      '@@map': '"record_categories"',
    },
    Revision: {
      id: 'Int @id @default(autoincrement())',
      record_id: 'Int',
      record: 'Record @relation(fields: [record_id], references: [id], onDelete: Cascade)',
      kind: 'String',
      data: 'String',
      created_at: 'String',
      created_by: 'Int?',
      '@@index': '[record_id, id]',
      '@@map': '"revisions"',
    },
    User: {
      id: 'Int @id @default(autoincrement())',
      login: 'String @unique',
      password_hash: 'String',
      display_name: "String @default(\"\")",
      created_at: 'String',
      apiKeys: 'ApiKey[]',
      connectors: 'Connector[]',
      '@@map': '"users"',
    },
    /** AI(MCP)の入口の鍵。鍵そのものは持たず、SHA-256 のハッシュだけ。prefix は鍵の先頭(照合する行を引くため) */
    ApiKey: {
      id: 'Int @id @default(autoincrement())',
      user_id: 'Int',
      user: 'User @relation(fields: [user_id], references: [id], onDelete: Cascade)',
      name: 'String',
      prefix: 'String @unique',
      hash: 'String',
      created_at: 'String',
      last_used_at: 'String?',
      last_ip: "String @default(\"\")",
      '@@map': '"api_keys"',
    },
    /**
     * claude.ai のコネクター用の一時的な入口(TK 決定 2026-12-03)。認証セッションごとに <管理画面のパス>/mcp/c/<ランダムな 32 桁> を払い出す。1 時間で無効。鍵の受け取りは 1 回だけ。
     * URL の一部(path_id)・client ID は推測できないランダムな値。secret・認可コード・鍵はハッシュだけを持つ。expires_at などの時刻は UNIX 秒
     */
    Connector: {
      id: 'Int @id @default(autoincrement())',
      user_id: 'Int',
      user: 'User @relation(fields: [user_id], references: [id], onDelete: Cascade)',
      sessions: 'McpSession[]',
      name: 'String',
      path_id: 'String @unique',
      client_id: 'String @unique',
      secret_hash: 'String',
      expires_at: 'Int',
      code_hash: "String @default(\"\")",
      code_challenge: "String @default(\"\")",
      code_redirect: "String @default(\"\")",
      code_expires: 'Int @default(0)',
      token_hash: "String @default(\"\")",
      created_at: 'String',
      last_used_at: 'String?',
      last_ip: "String @default(\"\")",
      '@@map': '"mcp_connectors"',
    },
    /** 一時的な入口の中の MCP の接続(Mcp-Session-Id)。入口(URL)ごとに管理し、入口が消えると一緒に消える。ID はハッシュだけ */
    McpSession: {
      id: 'Int @id @default(autoincrement())',
      connector_id: 'Int',
      connector: 'Connector @relation(fields: [connector_id], references: [id], onDelete: Cascade)',
      sid_hash: 'String @unique',
      created_at: 'String',
      last_used_at: 'String',
      '@@map': '"mcp_sessions"',
    },
    /** サイト全体の設定(WordPress の wp_options と同じ。値は JSON の文字列) */
    Option: {
      key: 'String @id',
      value: 'String',
      '@@map': '"options"',
    },
  },
}

/** 索引(db push のときだけ使う。オブジェクトでは同じ '@@index' を複数書けないため、ここに並べる) */
const INDEXES: Record<string, string[]> = {
  Record: ['[parent_id, kind, sort]', '[parent_id, status, published_at]', '[vdb_id]', '[owner_id]'],
}

/** Prisma の書式(schema.nodephp)にする。db push のため。 */
export function toPrisma(): string {
  const out: string[] = ['// 生成したファイル(lib/db/schema.ts から db-schema.ts で書き出す)。直接書き換えない。', '']
  out.push('datasource db {', `  provider = ${JSON.stringify(schema.datasource.provider)}`, `  url      = ${JSON.stringify(schema.datasource.url)}`, '}', '')
  for (const [name, fields] of Object.entries(schema.models)) {
    out.push(`model ${name} {`)
    for (const [k, v] of Object.entries(fields as Record<string, string>)) {
      out.push(k.startsWith('@@') ? `  ${k}(${v})` : `  ${k} ${v}`)
    }
    for (const ix of INDEXES[name] ?? []) out.push(`  @@index(${ix})`)
    out.push('}', '')
  }
  return out.join('\n')
}
