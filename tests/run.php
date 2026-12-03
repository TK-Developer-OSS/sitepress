<?php
/**
 * sitepress のセル(html タグ・安全な HTML・フォーム)のテスト。php tests/run.php
 * TS のコードを実際に NodePHP で動かし、出力を確かめる。
 */
declare(strict_types=1);

require_once __DIR__ . '/../nodephp/nodephp.php';
require_once __DIR__ . '/../core/Session.php';
require_once __DIR__ . '/../core/Js.php';
require_once __DIR__ . '/../core/Sanitize.php';
require_once __DIR__ . '/../core/Auth.php';
require_once __DIR__ . '/../core/Uploads.php';
require_once __DIR__ . '/../core/Module.php';

use LogicPHP\LogicChain\JsThrow;
use LogicPHP\LogicChain\Rt;
use NodePHP\Web\Html;
use Sitepress\Module;

ob_start(); // セッションの Cookie を送れるように、結果の表示は最後にまとめる
$root = dirname(__DIR__);
$tmp = sys_get_temp_dir() . '/sitepress-test-' . getmypid();
@mkdir($tmp);

/** $code を pages/ と同じ階層で実行し、export const out の値を描画した文字列か、例外の文字列を返す。 */
function runTs(string $root, string $code): string
{
    $file = $root . '/tests/__inline__.ts';
    file_put_contents($file, $code);
    try {
        $engine = new NodePHP\Engine($root);
        $engine->registerModule('sitepress', Module::exports('GET', '/test'));
        $ex = $engine->run($file);
        return Html::render($ex['out'] ?? null);
    } catch (JsThrow $e) {
        return 'throw:' . Rt::describeThrow($e);
    } finally {
        @unlink($file);
    }
}

$pass = 0;
$fail = 0;
$check = static function (string $name, string $got, string $want, bool $contains = false) use (&$pass, &$fail): void {
    $ok = $contains ? str_contains($got, $want) : $got === $want;
    if ($ok) {
        $pass++;
        echo "ok    {$name}\n";
    } else {
        $fail++;
        echo "FAIL  {$name}\n   want: {$want}\n   got : {$got}\n";
    }
};
$imp = "import { html, HTML, escapeHtml } from 'sitepress'\n";

$check('値はエスケープされる', runTs($root, $imp . 'const x = `<script>"\'&`; export const out = html`<p title="${x}">${x}</p>`'),
    '<p title="&lt;script&gt;&quot;&#039;&amp;">&lt;script&gt;&quot;&#039;&amp;</p>');
$check('入れ子と配列', runTs($root, $imp . 'export const out = html`<ul>${["a<", "b"].map(s => html`<li>${s}</li>`)}</ul>`'), '<ul><li>a&lt;</li><li>b</li></ul>');
$check('null・undefined・false は空', runTs($root, $imp . 'export const out = html`[${null}${undefined}${false}${0}]`'), '[0]');
$check('文字列は安全な HTML にならない', runTs($root, $imp . 'export const out = "<b>x</b>"'), '&lt;b&gt;x&lt;/b&gt;');
$check('html を関数として呼べない', runTs($root, $imp . 'export const out = (html as any)(["<script>"])'), 'throw:TypeError', true);
$check('配列を似せても通らない', runTs($root, $imp . 'const a: any = ["<script>"]; a.raw = ["<script>"]; export const out = (html as any)(a)'), 'throw:TypeError', true);
$check('文字列部分の書き換えは通らない',
    runTs($root, $imp . 'let s: any; const grab = (x: any) => (s = x); grab`ok`; s[0] = "<script>"; export const out = (html as any)(s)'), 'throw:TypeError', true);
$check('オブジェクトの埋め込みはエラー', runTs($root, $imp . 'export const out = html`${{ a: 1 }}`'), 'throw:TypeError', true);
$check('安全な HTML の写しは安全ではない', runTs($root, $imp . 'const h = html`<b>x</b>`; export const out = html`${{ ...h }}`'), 'throw:TypeError', true);
$check('安全な HTML は書き換えられない', runTs($root, $imp . 'const h: any = html`<b>x</b>`; h.html = "<script>"; export const out = h'), '<b>x</b>');
$check('HTML.isSafe', runTs($root, $imp . 'export const out = `${HTML.isSafe(html``)},${HTML.isSafe("x")},${HTML.isSafe({})}`'), 'true,false,false');
$check('escapeHtml', runTs($root, $imp . 'export const out = escapeHtml("<a>") + HTML.escape(1)'), '&amp;lt;a&amp;gt;1');

// フォーム
$form = "import { createMemberForm, FormContainer } from '../lib/FormContainer.ts'\nimport { html } from 'sitepress'\n";
$out = runTs($root, $form . 'const f = createMemberForm(); f.fill({ username: "<b>", email: "x", password: "a", passwordConfirm: "b", age: "200", gender: "evil", prefecture: "kyoto", terms: "1" }); f.validate(); export const out = f.render()');
$check('フォーム: 値はエスケープして書き戻す', $out, 'value="&lt;b&gt;"', true);
$check('フォーム: パスワードは書き戻さない', $out, 'name="password" id="f-password" value=""', true);
$check('フォーム: 選択肢に無い値は捨てる', str_contains($out, 'evil') ? 'found' : 'none', 'none');
$check('フォーム: CSRF の項目が入る', $out, 'name="_csrf"', true);
$check('フォーム: 必須のエラーは 1 回だけ', (string)substr_count(runTs($root, $form . 'const f = createMemberForm(); f.fill({}); f.validate(); export const out = f.render()'), '同意が必要です'), '1');
$check('フォーム: パスワード確認の不一致', runTs($root, $form . 'const f = createMemberForm(); f.fill({ username: "abc", email: "a@b.jp", password: "abcdefgh", passwordConfirm: "abcdefgX", age: "20", gender: "male", prefecture: "kyoto", terms: "1" }); export const out = String(f.validate()) + JSON.stringify(f.getErrors())'),
    'false{&quot;passwordConfirm&quot;:[&quot;パスワードが一致しません&quot;]}');
$check('フォーム: 正しい入力は通る', runTs($root, $form . 'const f = createMemberForm(); f.fill({ username: "abc", email: "A@B.jp", password: "abcdefgh", passwordConfirm: "abcdefgh", age: "20", gender: "male", prefecture: "kyoto", terms: "1" }); export const out = String(f.validate()) + f.getValues().email'),
    'truea@b.jp');
$check('フォーム: 危ない属性は付けられない', runTs($root, $form . 'export const out = String(new FormContainer().addField({ name: "a", label: "a", attributes: { onclick: "x" } }))'), 'throw:Error: attribute not allowed', true);
$check('フォーム: 外部への action は不可', runTs($root, $form . 'export const out = String(new FormContainer({ action: "//evil.example/" }))'), 'throw:Error: form action', true);

// 書き込みを禁じたあと(先読みの要求・defer の中)は、書き込みをエラーにする(黙って捨てない)。読むのはよい。
$ses = "import { session, HTML } from 'sitepress'\n";
runTs($root, $ses . 'session.set("k", "v"); export const out = HTML.csrfToken().length');
Sitepress\Session::lock('during a prefetch request');
$check('書き込み禁止: set はエラー', runTs($root, $ses . 'session.set("k", "w"); export const out = 1'), 'throw:Error: session: cannot be changed during a prefetch request', true);
$check('書き込み禁止: pull はエラー', runTs($root, $ses . 'export const out = session.pull("k")'), 'throw:Error: session: cannot be changed', true);
$check('書き込み禁止: delete・regenerate・destroy はエラー', runTs($root, $ses . 'let n = 0; for (const f of [() => session.delete("k"), () => session.regenerate(), () => session.destroy()]) { try { f() } catch (e) { n++ } } export const out = n'), '3');
$check('書き込み禁止: 読むのはよい', runTs($root, $ses . 'export const out = session.get("k") + ":" + HTML.csrfToken().length'), 'v:64');

// ---- ログイン(#20): 試行回数の制限・ハッシュ・呼べる場所
$authDir = sys_get_temp_dir() . '/sitepress-auth-' . bin2hex(random_bytes(6));
Sitepress\Auth::configure($authDir);
$authDir .= '/auth';
$u = ['id' => 1, 'login' => 'admin', 'name' => 'A', 'hash' => password_hash('right', PASSWORD_DEFAULT)];
$res = [];
for ($i = 0; $i < 5; $i++) {
    $res[] = Sitepress\Auth::attempt('admin', 'wrong', $u, '10.0.0.1');
}
$check('ログイン: 違うパスワードは -1', implode(',', $res), '-1,-1,-1,-1,-1');
$check('ログイン: 5 回失敗したら正しいパスワードでも待たされる', (string)(Sitepress\Auth::attempt('admin', 'right', $u, '10.0.0.2') > 0 ? 'locked' : 'open'), 'locked');
$check('ログイン: 同じ IP からは別の名前でも待たされる', (string)(Sitepress\Auth::attempt('other', 'x', null, '10.0.0.1') > 0 ? 'locked' : 'open'), 'locked');
$check('ログイン: ユーザーが無いときも -1', (string)Sitepress\Auth::attempt('nobody', 'x', null, '10.0.0.3'), '-1');
$check('ログイン: 記録に IP と名前をそのまま書かない', (string)count(array_filter(array_map('file_get_contents', glob($authDir . '/*.json')), static fn($c) => str_contains($c, '10.0.0') || str_contains($c, 'admin'))), '0');
$check('ログイン: 記録のディレクトリは Web から塞ぐ', trim((string)@file_get_contents($authDir . '/.htaccess')), 'Require all denied');
$check('ログイン: 失敗の記録がある', (string)count(glob($authDir . '/*.json')), '4');
array_map('unlink', [...(glob($authDir . '/*.json') ?: []), $authDir . '/.htaccess']);
@rmdir($authDir);
@rmdir(dirname($authDir));
$check('ログイン: ハッシュと照合', Sitepress\Auth::verify('pw', Sitepress\Auth::hash('pw')) && !Sitepress\Auth::verify('px', Sitepress\Auth::hash('pw')) && !Sitepress\Auth::verify('', '') ? 'ok' : 'ng', 'ok');
$authTs = static function (bool $admin, bool $login, string $code) use ($root): string {
    $file = $root . '/tests/__inline__.ts';
    file_put_contents($file, "import { auth } from 'sitepress'\n" . $code);
    try {
        $engine = new NodePHP\Engine($root);
        $engine->registerModule('sitepress', Module::exports('GET', '/test', $admin, '/sitepress_admin', $login));
        $ex = $engine->run($file);
        return Rt::toStr($ex['out'] ?? '');
    } catch (JsThrow $e) {
        return 'throw:' . Rt::describeThrow($e);
    } finally {
        @unlink($file);
    }
};
$check('ログイン: 公開側では auth.login を呼べない', $authTs(false, false, 'export const out = auth.login("a", "b", null)'), 'throw:Error: auth.login: not allowed here', true);
$check('ログイン: 公開側では auth.hash を呼べない', $authTs(false, false, 'export const out = auth.hash("a")'), 'throw:Error: auth.hash: not allowed here', true);
$check('ログイン: ログインの画面では auth.verify を呼べない', $authTs(false, true, 'export const out = auth.verify("a", "b")'), 'throw:Error: auth.verify: not allowed here', true);
$check('ログイン: ログインしていなければ auth.user は null', $authTs(false, false, 'export const out = String(auth.user())'), 'null');

// ---- 画像のアップロード(#24): 中身で種類を判定・メタデータを除く・名前は作り直す
$upDir = sys_get_temp_dir() . '/sitepress-up-' . bin2hex(random_bytes(6));
$up = new Sitepress\Uploads($upDir, '/u');
$chunk = static fn(string $t, string $d): string => pack('N', strlen($d)) . $t . $d . pack('N', crc32($t . $d));
$png = "\x89PNG\r\n\x1a\n" . $chunk('IHDR', pack('NNCCCCC', 2, 2, 8, 2, 0, 0, 0)) . $chunk('tEXt', "Comment\0GPS-SECRET")
    . $chunk('IDAT', gzcompress(str_repeat("\0" . str_repeat("\xff\0\0", 2), 2))) . $chunk('IEND', '');
$tmp = tempnam(sys_get_temp_dir(), 'sp');
file_put_contents($tmp, $png);
$r = $up->saveFile($tmp);
$check('アップロード: PNG を保存', is_array($r) ? preg_replace('#[0-9a-f]{16}#', 'X', $r['url']) . " {$r['width']}x{$r['height']}" : (string)$r, '/u/' . date('Y/m') . '/X.png 2x2');
$check('アップロード: PNG の文字のチャンクを除く', is_array($r) && !str_contains((string)file_get_contents($upDir . '/' . $r['name']), 'GPS-SECRET') ? 'ok' : 'ng', 'ok');
$check('アップロード: .htaccess で PHP を止める', str_contains((string)@file_get_contents($upDir . '/.htaccess'), 'php_flag engine off') ? 'ok' : 'ng', 'ok');
file_put_contents($tmp, '<?php echo 1;');
$check('アップロード: 画像でないものは拒む', (string)json_encode($up->saveFile($tmp)), '"Only JPEG, PNG, GIF and WebP images can be uploaded"');
file_put_contents($tmp, "GIF89a" . str_repeat("\0", 20) . '<?php echo 1; ?>');
$check('アップロード: 壊れた画像は拒む', is_string($up->saveFile($tmp)) ? 'rejected' : 'saved', 'rejected');
$jpg = "\xFF\xD8" . "\xFF\xE0" . pack('n', 16) . "JFIF\0\1\1\0\0\1\0\1\0\0" . "\xFF\xE1" . pack('n', 14) . "Exif\0\0GPS-X!" . "\xFF\xFE" . pack('n', 6) . "note" . "\xFF\xDA" . pack('n', 8) . "\1\1\0\0?\0" . "DATA\xFF\xD9";
$s2 = Sitepress\Uploads::stripJpeg($jpg);
$check('アップロード: JPEG の Exif とコメントを除く', $s2 !== null && !str_contains($s2, 'GPS-X') && !str_contains($s2, 'note') && str_contains($s2, 'JFIF') && str_ends_with($s2, "DATA\xFF\xD9") ? 'ok' : 'ng', 'ok');
$check('アップロード: 形のおかしい JPEG は null', var_export(Sitepress\Uploads::stripJpeg("\xFF\xD8\xFF\xE1\x00\x50abc"), true), 'NULL');
$check('アップロード: 決まった形の名前のほかは消さない', var_export($up->delete('../../etc/passwd'), true) . var_export($up->delete(is_array($r) ? $r['name'] : ''), true), 'falsetrue');
$check('アップロード: 一覧', (string)count($up->list()), '0');
@unlink($tmp);
@unlink($upDir . '/.htaccess');
@rmdir($upDir);
$check('アップロード: 公開側では使えない', $authTs(false, false, "import { uploads } from 'sitepress'\nexport const out = uploads.list()"), 'throw:Error: uploads.list: not allowed here', true);

// ---- 公開側のメニュー(サイトの設定 menu)
$check('メニュー: 表示名|URL。javascript: や // や空白入りは落とす', runTs($root, "import { parseMenu } from '../lib/site/layout.ts'\nexport const out = JSON.stringify(parseMenu('Home|/\\nBad|javascript:alert(1)\\nExt|https://example.com/x\\nProto|//evil.com\\nSp|/a b\\nnobar\\n|/empty'))"), htmlspecialchars('[{"label":"Home","href":"/"},{"label":"Ext","href":"https://example.com/x"}]', ENT_QUOTES));

// ---- DB の層(lib/db)。スキーマを書き出して一時ファイルの sqlite に db push し、tests/db.ts を管理画面・公開側の両方で動かす
date_default_timezone_set('Asia/Tokyo');
$dbDir = sys_get_temp_dir() . '/sitepress-db-' . bin2hex(random_bytes(6));
mkdir($dbDir);
$php = escapeshellarg(PHP_BINARY);
shell_exec("{$php} " . escapeshellarg($root . '/nodephp/bin/run.php') . ' ' . escapeshellarg($root . '/db-schema.ts') . ' > ' . escapeshellarg($dbDir . '/schema.nodephp'));
$push = (string)shell_exec("{$php} " . escapeshellarg($root . '/nodephp/bin/db.php') . ' push --create --schema ' . escapeshellarg($dbDir . '/schema.nodephp') . ' --url ' . escapeshellarg('file:' . $dbDir . '/t.sqlite') . ' 2>&1');
$check('DB: db push で表を作る', str_contains($push, 'applied') ? 'applied' : $push, 'applied');
$dbRun = static function (bool $admin, string $fn, array $args, string $file = '/tests/db.ts') use ($root, $check): mixed {
    $engine = new NodePHP\Engine($root);
    $engine->registerModule('sitepress', Module::exports('GET', '/test', $admin, '/sitepress_admin'));
    try {
        $ex = $engine->run($root . $file);
        $r = $engine->call($ex[$fn], $args);
        foreach ($r->a as $line) {
            $check('DB: ' . substr($line, 4), str_starts_with($line, 'ok  ') ? 'ok' : $line, 'ok');
        }
        return $ex['draftId'] ?? 0;
    } catch (JsThrow $e) {
        $check("DB: {$fn} が最後まで動く", 'throw:' . Rt::describeThrow($e), 'ok');
        return 0;
    }
};
$draftId = $dbRun(true, 'admin', ['file:' . $dbDir . '/t.sqlite']);
$dbRun(false, 'visitor', ['file:' . $dbDir . '/t.sqlite', $draftId]);
// 取り込みは空の DB で(db push し直す)。サイトの投稿データ(seed/site.ts)とそのテスト(seed/test.ts)はサイトごとのもので、公開リポジトリには無い。無ければ飛ばす
if (is_file($root . '/seed/site.ts')) {
shell_exec("{$php} " . escapeshellarg($root . '/nodephp/bin/db.php') . ' push --create --schema ' . escapeshellarg($dbDir . '/schema.nodephp') . ' --url ' . escapeshellarg('file:' . $dbDir . '/seed.sqlite') . ' 2>&1');
$dbRun(true, 'seedImport', ['file:' . $dbDir . '/seed.sqlite'], '/seed/test.ts');
} else {
    $check('DB: 取り込み(seed/site.ts が無いので飛ばす)', 'ok', 'ok');
}
array_map('unlink', glob($dbDir . '/*'));
rmdir($dbDir);

// ---- 詳細ページのテンプレート(記事の本文に {{…}} で DB の値を差し込む)
$tpl = "import { renderTemplate } from '../lib/site/template.ts'\n"
    . "const rec: any = { title: 'A<b>\"', slug: 'a', published_at: null, body: [{ type: 'classic', html: '<p>desc</p>' }], fields: { image: null, note: '<em>x</em>', rank: 3 } }\n"
    . "const defs: any = [{ key: 'image', input: 'image' }, { key: 'note', input: 'html' }, { key: 'rank', input: 'number' }]\n";
$check('テンプレート: 値はエスケープ', runTs($root, $tpl . 'export const out = renderTemplate(`<a href="/x" title="{{title}}">{{title}}</a>`, rec, defs)'), '<a href="/x" title="A&lt;b&gt;&quot;">A&lt;b&gt;&quot;</a>');
$check('テンプレート: 本文と HTML の項目はサニタイズした HTML', runTs($root, $tpl . 'export const out = renderTemplate(`{{body}}{{fields.note}}`, rec, defs)'), '<p>desc</p><em>x</em>');
$check('テンプレート: 値が無いときだけ・あるときだけ', runTs($root, $tpl . 'export const out = renderTemplate(`{{#fields.image}}<img src="{{fields.image}}">{{/fields.image}}{{^fields.image}}none{{/fields.image}}{{#fields.rank}}r{{fields.rank}}{{/fields.rank}}`, rec, defs)'), 'noner3');
$check('テンプレート: 知らない名前は空', runTs($root, $tpl . 'export const out = renderTemplate(`[{{nothing}}{{fields.nothing}}]`, rec, defs)'), '[]');
$check('テンプレート: 差し込んだ値の URL も検査する', runTs($root, $tpl . 'rec.fields.image = "javascript:alert(1)"; export const out = renderTemplate(`<img src="{{fields.image}}" alt="">`, rec, defs)'), '<img alt="">');
$check('テンプレート: script は消える', runTs($root, $tpl . 'export const out = renderTemplate(`<p class="x">{{title}}</p><script>alert(1)</script>`, rec, defs)'), '<p class="x">A&lt;b&gt;&quot;</p>');
$tpl2 = "import { render, recordScope, valuesScope } from '../lib/site/template.ts'\nimport { html } from 'sitepress'\n"
    . "const defs: any = [{ key: 'area', input: 'select', options: [{ value: 'n', label: 'North' }] }, { key: 'late', input: 'checkbox' }]\n"
    . "const rows: any[] = [{ title: 'A', slug: 'a', published_at: null, fields: { area: 'n', late: 1 } }, { title: '{{q}}<i>', slug: 'b', published_at: null, fields: { area: null, late: 0 } }]\n"
    . "const top = valuesScope({ title: ['Page', 'text'], q: ['k', 'text'], form: ['', 'slot'] })\n";
$check('テンプレート: 一覧・選択肢の表示名・チェックボックス・親の値', runTs($root, $tpl2 . 'export const out = render(`{{title}}:{{#items}}[{{title}}/{{fields.area}}/{{fields.late}}{{#fields.late}}!{{/fields.late}}/{{q}}]{{/items}}{{^items}}none{{/items}}`, valuesScope({}, { items: rows.map(r => recordScope(r, defs, "/x/" + r.slug, top)) }, top))'), 'Page:[A/North/Yes!/k][{{q}}&lt;i&gt;///k]');
$check('テンプレート: 0 件', runTs($root, $tpl2 . 'export const out = render(`{{#items}}x{{/items}}{{^items}}none{{/items}}`, valuesScope({}, { items: [] }, top))'), 'none');
$check('テンプレート: 部品はサニタイズの後に入る', runTs($root, $tpl2 . 'export const out = render(`<div>{{form}}</div><form><input></form>`, top, { form: html`<form method="get"><input name="q"></form>` })'), '<div><form method="get"><input name="q"></form></div>');
$check('テンプレート: 部品を渡さなければ消える・属性の中は文字', runTs($root, $tpl2 . 'export const out = render(`<a href="/x" title="{{form}}">{{form}}</a><sp-slot name="x"></sp-slot>`, top)'), '<a href="/x" title="&lt;sp-slot name=form&gt;&lt;/sp-slot&gt;"></a>');

@rmdir($tmp);
echo "\n{$pass} passed, {$fail} failed\n";
exit($fail ? 1 : 0);
