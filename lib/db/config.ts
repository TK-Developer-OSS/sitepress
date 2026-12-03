/**
 * DB の接続情報(TK 指示: 接続情報は TS 側に持つ)。Prisma の datasource と同じ形。
 * provider は sqlite に限らない(mysql・postgresql の URL に差し替えられる)。
 * sqlite の相対パスは sitepress のディレクトリが基準。ファイルが無いと動かない(ドライバはファイルを作らない)。
 */
export const datasource = {
  provider: 'sqlite',
  url: 'file:../../data/sitepress.sqlite',
}
