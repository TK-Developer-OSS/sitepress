<?php
/**
 * sitepress の設定。index.php が読み込む(Web から直接は開けない)。
 * インストーラー(#28)ができたら、管理画面のパスはランダムな値を書き込む。
 */
return [
    // DB の接続情報は TS 側(lib/db/config.ts)に持つ(TK 指示)
    // 公開のサイトの URL(末尾の / なし)。canonical・OGP・サイトマップの絶対 URL に使う(リクエストの Host からは作らない)
    'site_url' => 'https://example.com',
    // 管理画面の URL の 1 段目(英数字・-・_)
    'admin_path' => 'sitepress_admin',
    // トップ(/)に出す HTML のファイル(null なら CMS の固定ページ home)
    'top_page' => null,
    // 画像のアップロード先(#24)。省略時は public_html/assets/uploads と /assets/uploads
    // 'uploads_dir' => dirname(__DIR__) . '/assets/uploads',
    // 'uploads_url' => '/assets/uploads',
    // ログインの試行回数の記録などを置く、公開ディレクトリの外のディレクトリ。省略時は <サイト>/data
    // 'data_dir' => dirname(__DIR__, 2) . '/data',
];
