<?php
/**
 * sitepress のインストーラー(#28)。コマンドラインだけで動く(Web からは .htaccess で塞いである)。
 *
 *   cd public_html/sitepress
 *   php bin/install.php --user=NAME [--password=PW] [--seed] [--db-url=URL] [--keep-admin-path]
 *
 * 1. 表の定義(lib/db/schema.ts)を schema.nodephp に書き出し、db push で DB のファイルと表を作る
 * 2. 仮想データベース articles・pages を作る(--seed ならサイトの投稿データ seed/site.ts も取り込む。サイトごとのもので、公開リポジトリには無い)
 * 3. 最初の管理者を作る(パスワードは 8 文字以上。--password が無ければ画面に出さずに聞く)
 * 4. config.php の管理画面のパス(admin_path)を、推測できないランダムな値に書き換える(--keep-admin-path なら変えない)
 * すでにユーザーがいれば何もせずに終わる。
 */
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

$root = dirname(__DIR__);
require_once $root . '/nodephp/nodephp.php';
foreach (['Session', 'Js', 'Sanitize', 'Auth', 'Uploads', 'Module'] as $f) {
    require_once "{$root}/core/{$f}.php";
}

use LogicPHP\LogicChain\JsObject;
use LogicPHP\LogicChain\JsThrow;
use LogicPHP\LogicChain\Rt;

date_default_timezone_set('Asia/Tokyo');

$opt = getopt('', ['user:', 'password:', 'seed', 'db-url:', 'keep-admin-path', 'config:', 'help']);
if (isset($opt['help']) || !isset($opt['user'])) {
    fwrite(STDERR, "usage: php bin/install.php --user=NAME [--password=PW] [--seed] [--db-url=URL] [--keep-admin-path]\n");
    exit(2);
}
$fail = static function (string $m): never {
    fwrite(STDERR, "install: {$m}\n");
    exit(1);
};
$user = (string)$opt['user'];
$password = isset($opt['password']) ? (string)$opt['password'] : null;
if ($password === null) {
    // 画面に出さずに 2 回聞く
    $ask = static function (string $prompt): string {
        fwrite(STDOUT, $prompt);
        $tty = stream_isatty(STDIN);
        if ($tty) {
            shell_exec('stty -echo');
        }
        $v = rtrim((string)fgets(STDIN), "\r\n");
        if ($tty) {
            shell_exec('stty echo');
            fwrite(STDOUT, "\n");
        }
        return $v;
    };
    $password = $ask('Password for ' . $user . ': ');
    if ($ask('Again: ') !== $password) {
        $fail('the passwords do not match');
    }
}
// DB に触る前に、名前とパスワードの決まりを確かめる(lib/db の userCreate と同じ決まり)
if (!preg_match('/^[A-Za-z0-9_.@-]{1,64}$/', $user)) {
    $fail('--user: use 1-64 letters, numbers and _ . @ -');
}
if (strlen($password) < 8 || strlen($password) > 72 || $password === 'admin' || strcasecmp($password, $user) === 0) {
    $fail('password: 8-72 bytes, and not "admin" or the same as the user name');
}
$dbUrl = (string)($opt['db-url'] ?? '');
$configFile = (string)($opt['config'] ?? $root . '/config.php');
$php = escapeshellarg(PHP_BINARY);

// 1. 表を作る
$schemaFile = $root . '/schema.nodephp';
$schema = shell_exec("{$php} " . escapeshellarg($root . '/nodephp/bin/run.php') . ' ' . escapeshellarg($root . '/db-schema.ts') . ' 2>&1');
if (!is_string($schema) || !str_contains($schema, 'datasource db')) {
    $fail("could not write the schema:\n" . $schema);
}
file_put_contents($schemaFile, $schema);
$push = (string)shell_exec("cd " . escapeshellarg($root) . " && {$php} nodephp/bin/db.php push --create --schema schema.nodephp"
    . ($dbUrl !== '' ? ' --url ' . escapeshellarg($dbUrl) : '') . ' 2>&1');
$lines = array_values(array_filter(explode("\n", trim($push)), static fn($l) => str_starts_with($l, '-- ') || str_starts_with($l, 'Created ')));
if (!str_contains($push, '-- applied') && !str_contains($push, 'already in sync')) {
    $fail("db push failed:\n" . $push);
}
echo implode("\n", $lines), "\n";

// 2・3. DB の中身と最初の管理者(管理画面の権限で TS を動かす)
$engine = new NodePHP\Engine($root);
$engine->registerModule('sitepress', Sitepress\Module::exports('GET', '/install', true, '/install'));
try {
    $ex = $engine->run($root . '/bin/install.ts');
    $r = $engine->call($ex['install'], [$dbUrl, $user, $password, isset($opt['seed'])]);
} catch (JsThrow $e) {
    $fail('Uncaught ' . Rt::describeThrow($e));
}
if (!$r instanceof JsObject || ($r->p['ok'] ?? false) !== true) {
    $fail($r instanceof JsObject ? Rt::toStr($r->p['error'] ?? 'failed') : 'failed');
}
echo $r->p['created'] ? "Created the virtual databases (Posts, Pages)" . ($r->p['posts'] ? " and imported {$r->p['posts']} posts" : '') . ".\n" : '';
echo "Created the administrator: {$user}\n";

// 4. 管理画面のパスをランダムにする
$config = (string)file_get_contents($configFile);
if (!isset($opt['keep-admin-path'])) {
    $path = 'sp-' . bin2hex(random_bytes(8));
    $new = preg_replace("/('admin_path'\\s*=>\\s*)'[A-Za-z0-9_-]+'/", "\${1}'{$path}'", $config, 1, $n);
    if ($n !== 1 || $new === null) {
        $fail("could not find 'admin_path' in {$configFile}");
    }
    file_put_contents($configFile, $new, LOCK_EX);
    echo "Admin path: /{$path}  (written to {$configFile}. Keep this URL; it is not linked from the site.)\n";
} else {
    preg_match("/'admin_path'\\s*=>\\s*'([A-Za-z0-9_-]+)'/", $config, $m);
    echo 'Admin path: /' . ($m[1] ?? '?') . "\n";
}
echo "Done.\n";
