/**
 * インストーラー(#28)の DB の部分。bin/install.php が、表を作ったあとに管理画面の権限で呼ぶ。
 * 仮想データベース articles・pages を作り(--seed ならサイトの投稿データ seed/site.ts も取り込む)、最初の管理者を作る。
 * すでにユーザーがいれば何もしない(入れ直しは DB のファイルを消してから)。
 */
import { db, useDatabase } from '../lib/db/index.ts'
import { importSeed, hasSeed } from '../lib/db/seed.ts'

export async function install(url: string, login: string, password: string, seed: boolean) {
  if (url !== '') useDatabase(url)
  if ((await db.users.count()) > 0) return { ok: false, error: 'Already installed: a user exists. Delete the database file to install again.' }
  if (seed && !(await hasSeed())) return { ok: false, error: '--seed needs site data in seed/site.ts, which is not there.' }
  // 管理者を先に作る(名前・パスワードの誤りで DB が中途半端にならないように)
  const u = await db.users.create({ login, password, display_name: 'Administrator' })
  if (!u.ok) return { ok: false, error: Object.entries(u.errors).map(([k, v]) => `${k}: ${v}`).join('; ') }
  const created = await db.init()
  const posts = created && seed ? await importSeed() : 0
  return { ok: true, error: '', created, posts }
}
