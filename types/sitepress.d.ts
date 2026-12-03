// エディタと tsc 向けの型定義。実体は PHP(sitepress/core/Module.php)が登録する。
declare module 'sitepress' {
  /** 安全な HTML の値。PHP 側(html`...` や HTML.csrfField())だけが作れる。テンプレートはこの値だけをそのまま出す。 */
  export interface SafeHtml {
    readonly __sitepressSafeHtml: never
  }

  /** 現在のリクエスト。すべて読み取り専用。 */
  export const request: {
    /** 'GET' | 'HEAD' | 'POST'(それ以外は入口で 405) */
    readonly method: string
    /** クエリを除いたパス。例: '/index' */
    readonly path: string
    /** クエリ文字列の値。同じ名前が複数あるものと配列形式は含まない。 */
    readonly query: Readonly<Record<string, string | undefined>>
    /** POST のフォームの値。name="x[]" は文字列の配列になる。CSRF トークン(_csrf)は含まない。 */
    readonly body: Readonly<Record<string, string | readonly string[] | undefined>>
    /** Cookie。セッション ID は含まない。 */
    readonly cookies: Readonly<Record<string, string | undefined>>
  }

  /** サイト内の別のパスへリダイレクトして、処理を打ち切る。外部 URL は指定できない。POST の後は 303 を使う。 */
  export function redirect(path: string, status?: 301 | 302 | 303 | 307 | 308): never

  /** 404(ページが見つかりません)を返して、処理を打ち切る。ページの有無は render() の中で判定する(defer の中では使えない)。 */
  export function notFound(): never

  /** HTML の特殊文字をエスケープする(HTML.escape と同じ)。 */
  export function escapeHtml(text: unknown): string

  /**
   * ソースに書いた HTML に値を埋め込んで、安全な HTML を作るタグ。
   * 値は自動でエスケープする。SafeHtml はそのまま、配列は中身を順に、null・undefined・false は空になる。
   * 属性の値は必ず引用符で囲むこと: html`<a href="${url}">`
   */
  export function html(strings: TemplateStringsArray, ...values: unknown[]): SafeHtml

  export const HTML: {
    /** htmlspecialchars と同じエスケープ。 */
    escape(text: unknown): string
    /** フォームに入れる CSRF トークンの hidden 項目。POST はすべて入口で照合される。 */
    csrfField(): SafeHtml
    /** CSRF トークンの文字列(fetch で X-CSRF-Token ヘッダーに入れる用)。 */
    csrfToken(): string
    isSafe(value: unknown): value is SafeHtml
    /**
     * 許可リスト方式で HTML をサニタイズして、安全な HTML にする(本文・HTML の項目用)。
     * slots を渡すと、HTML の中の <sp-slot name="名前"></sp-slot> をその安全な HTML(コードで作ったフォームなど)に置き換える。
     */
    sanitize(html: string | null | undefined, slots?: Record<string, SafeHtml>): SafeHtml
    /** HTML から検索や抜粋用の文字だけを取り出す。 */
    text(html: string): string
    /** 保存用: 許可リスト方式でサニタイズした HTML を文字列で返す(長すぎると RangeError)。 */
    clean(html: string): string
  }

  /** セッション。保存できるのは 文字列・数値・真偽値・null だけ。 */
  export const session: {
    get(key: string): string | number | boolean | null | undefined
    set(key: string, value: string | number | boolean | null): void
    delete(key: string): void
    /** 読んで消す(一度だけ出すメッセージ用)。 */
    pull(key: string): string | number | boolean | null | undefined
    /** ログインの前後で呼ぶ。セッション ID と CSRF トークンを作り直す。 */
    regenerate(): void
    destroy(): void
  }

  /** サイトの情報。 */
  export const site: {
    /** 管理画面の URL の先頭(例: '/sitepress_admin')。設定で変わるので、管理画面の URL は必ずこれから作る。 */
    readonly adminBase: string
    /** 管理画面のリクエストで、ログインしているか */
    readonly isAdmin: boolean
    /** 管理画面のログインの画面か(まだログインしていない) */
    readonly isLoginPage: boolean
    /** 検証用の設定(SITEPRESS_DEBUG=1)か */
    readonly isDebug: boolean
    /** 公開のサイトの URL(config.php の site_url。末尾の / なし。例: 'https://example.com')。canonical・OGP・サイトマップに使う */
    readonly url: string
    /** AI(MCP)の入口のリクエストか(鍵の認証が通ると isAdmin も真になる) */
    readonly isMcp: boolean
  }

  /** アップロードした画像 */
  export interface UploadedFile { url: string; name: string; type: string; width: number; height: number; size: number; time?: number }

  /**
   * 画像のアップロード(#24)。管理画面でログインしているときだけ(limit のほか)。PHP のセルが中身で種類を判定して保存する。
   * フォームは enctype="multipart/form-data" にすること。
   */
  export const uploads: {
    /** 1 ファイルの上限(バイト。サーバーの設定も含む) */
    limit(): number
    /** フォームの項目 field で送られた画像を保存する。送られていなければ null */
    save(field: string): { ok: true; file: UploadedFile } | { ok: false; error: string } | null
    /** base64(data: URL も可)で渡された画像を保存する(AI の入口から。検査は save と同じ) */
    saveBase64(data: string): { ok: true; file: UploadedFile } | { ok: false; error: string }
    /** アップロードした画像(新しい順) */
    list(): UploadedFile[]
    /** 名前('2026/12/0123456789abcdef.jpg')の画像を消す */
    delete(name: string): boolean
  }

  /** ログイン中のユーザー */
  export interface AuthUser { id: number; login: string; name: string }

  /** 管理画面のログイン(#20)。照合・セッション・試行回数の制限は PHP のセル。ユーザーの表は TS(lib/db/users.ts)が読む */
  export const auth: {
    /** ログイン中のユーザー(いなければ null) */
    user(): AuthUser | null
    /**
     * ログインを試す(ログインの画面だけ)。user は users 表から引いたもの(無ければ null。そのときも同じ時間をかけて失敗する)。
     * @return 0 は成功(セッション ID を作り直す)、-1 は名前かパスワードが違う、正の数はログインできるまでの秒数(失敗が続いたとき)
     */
    login(login: string, password: string, user: { id: number; login: string; name: string; hash: string } | null): number
    /** ログアウト(セッションを消す。管理画面だけ) */
    logout(): void
    /** パスワードのハッシュ(password_hash。管理画面とログインの画面だけ) */
    hash(password: string): string
    /** パスワードの照合(password_verify。管理画面だけ) */
    verify(password: string, hash: string): boolean
    /** ログイン中のユーザーの名前が変わったとき。regenerate はパスワードを変えたとき(セッション ID を作り直す) */
    refresh(login: string, name: string, regenerate: boolean): void
  }

  /**
   * AI(MCP)の入口(routes/mcp.ts)。body・ip・keyPrefix・authorize は入口のリクエストだけ、newKey は管理画面だけで使える。
   */
  export const mcp: {
    /** 送られた JSON の文字列 */
    body(): string
    /** 送ってきた IP */
    ip(): string
    /** Bearer の鍵の先頭 12 桁(鍵の形でなければ null) */
    keyPrefix(): string | null
    /**
     * 鍵を照合する。row は db.apiKeys.forPrefix で引いた行(無ければ null。そのときも失敗として数える)。
     * @return 0 は成功(site.isAdmin が真になり、auth.user() は鍵のユーザー)、-1 は鍵が違う、正の数は使えるまでの秒数
     */
    authorize(row: { id: number; user_id: number; login: string; name: string; hash: string } | null): number
    /** 新しい鍵(管理画面だけ)。token は利用者に一度だけ見せ、DB には prefix と hash だけを入れる */
    newKey(): { token: string; prefix: string; hash: string }
    /** 要求のメソッド(入口だけ) */
    method(): string
    /** Origin が無いか、このサイトのものか(入口だけ) */
    originOk(): boolean
    /** 送られた MCP の接続 ID(Mcp-Session-Id。無ければ ''。入口だけ) */
    session(): string
    /** Bearer の鍵が付いているか(入口だけ) */
    hasToken(): boolean
    // ---- claude.ai のコネクター用の一時的な入口(OAuth。routes/connector.ts・admin/pages/connect.ts)
    /** 一時的な入口の ID(サイトの直下の /<ID>)。通常の /mcp なら null(入口だけ) */
    connector(): string | null
    /** 一時的な入口のどの部分か(入口だけ) */
    route(): 'mcp' | 'resource' | 'server' | 'token' | 'authorize'
    /** トークンの要求のフォーム。Basic 認証なら basicId・basicSecret も入る(入口だけ) */
    form(): Record<string, string>
    /** 秘密の値をハッシュ(SHA-256)と照合する。失敗は IP ごとに数える。0 は一致、-1 は違う、正の数は使えるまでの秒数(入口だけ) */
    check(value: string, hash: string): number
    /** ランダムな値の 16 進(bytes は 8〜32) */
    randomHex(bytes: number): string
    sha256(value: string): string
    /** PKCE の S256 */
    pkceS256(verifier: string): string
    /** claude.ai の戻り先として認める URL か */
    isClientRedirect(url: string): boolean
    /** claude.ai の戻り先へ転送する(管理画面だけ。決まった URL だけ)。処理はここで打ち切る */
    redirectClient(url: string, query: Record<string, string>): never
  }

  // DB の型と db は lib/db/index.ts(sitepress の TS)にある。

}
