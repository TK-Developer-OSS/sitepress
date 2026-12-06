<?php
/**
 * XSS・SQL インジェクションのテストのハーネス(TEST.md の項目を実施する)。php tests/security/harness.php [--dir=PATH]
 *
 * tests/mcp/harness.php と同じやり方: サイト一式を作業用のディレクトリ(既定は <サイト>/work/security-harness。リポジトリの外)に写し、
 * インストーラーで空の DB を作り、PHP の組み込みサーバーで別に立てて HTTP で通しで確かめる。
 * Apache の環境・本物の DB・アップロード先・試行回数の記録には触れない。サイトの投稿データ seed/ は使わない。
 * 骨組み(仮想データベース・リスト・項目)は MCP の道具で作り、攻撃の文字列は管理画面のフォーム(ブラウザと同じ POST)から入れる。
 *
 * 判定:
 *   - XSS: 応答の HTML を DOM にして、印(テストごとの固有の文字列)を含む <script>・on* 属性・javascript: の URL・危険な要素が
 *     「要素として」できていないか。あわせて、送った文字列がそのまま(エスケープされずに)応答に出ていないか。
 *   - SQL: 500 にならない・DB のエラーの文が出ない・件数が「文字どおりに探した」ときの件数と一致する・パスワードのハッシュが出ない・
 *     最後に表と件数が変わっていない(PRAGMA integrity_check も)。
 */
declare(strict_types=1);

$opts = getopt('', ['dir:']);
$site = dirname(__DIR__, 2);
$config = require $site . '/config.php';
$admin = '/' . $config['admin_path'];

// ---- 作業用のディレクトリ
$tmp = rtrim($opts['dir'] ?? dirname($site, 2) . '/work/security-harness', '/');
if (str_starts_with(realpath(dirname($tmp)) ?: '', $site)) {
    fwrite(STDERR, "--dir must be outside the sitepress repository\n");
    exit(2);
}
if (is_dir($tmp)) {
    if (!is_file("$tmp/.security-harness") && count(scandir($tmp)) > 2) {
        fwrite(STDERR, "$tmp exists and was not made by this harness\n");
        exit(2);
    }
    exec('rm -rf ' . escapeshellarg($tmp));
}
@mkdir($tmp, 0777, true);
file_put_contents("$tmp/.security-harness", "made by public_html/sitepress/tests/security/harness.php\n");
$copy = static function (string $from, string $to) use (&$copy, $site): void {
    @mkdir($to, 0777, true);
    foreach (new DirectoryIterator($from) as $f) {
        if ($f->isDot() || $f->getFilename() === '.git' || $f->getPathname() === "$site/seed") {
            continue;
        }
        $f->isDir() ? $copy($f->getPathname(), $to . '/' . $f->getFilename()) : copy($f->getPathname(), $to . '/' . $f->getFilename());
    }
};
$copy($site, "$tmp/public_html/sitepress");
@mkdir("$tmp/public_html/assets/uploads", 0777, true);
@mkdir("$tmp/data", 0777, true);
$user = 'harness';
$pass = bin2hex(random_bytes(12));
exec(implode(' ', array_map('escapeshellarg', ['php', "$tmp/public_html/sitepress/bin/install.php", "--user=$user", "--password=$pass", '--keep-admin-path'])) . ' 2>&1', $out, $code);
if ($code !== 0) {
    fwrite(STDERR, "install failed:\n" . implode("\n", $out) . "\n");
    exit(2);
}
$pdo = new PDO("sqlite:$tmp/data/sitepress.sqlite");
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

// ---- サーバー
$port = 0;
for ($p = 18800; $p < 18900 && $port === 0; $p++) {
    $s = @stream_socket_server("tcp://127.0.0.1:$p");
    if ($s) {
        fclose($s);
        $port = $p;
    }
}
$H = "http://127.0.0.1:$port";
$log = "$tmp/server.log";
$proc = proc_open(['php', '-S', "127.0.0.1:$port", '-t', "$tmp/public_html", "$tmp/public_html/sitepress/tests/mcp/router.php"],
    [0 => ['file', '/dev/null', 'r'], 1 => ['file', $log, 'a'], 2 => ['file', $log, 'a']], $pipes, null,
    ['PHP_CLI_SERVER_WORKERS' => '4', 'PATH' => getenv('PATH') ?: '/usr/bin:/bin']);
register_shutdown_function(static function () use (&$proc): void {
    if (is_resource($proc)) {
        proc_terminate($proc);
        proc_close($proc);
    }
});
for ($i = 0; $i < 50 && !@fsockopen('127.0.0.1', $port); $i++) {
    usleep(100000);
}

// ---- HTTP
/** @return array{0:int,1:array<string,string|list<string>>,2:string} */
function http(string $method, string $url, string|array|null $body = null, array $headers = [], ?string $jar = null): array
{
    $h = [];
    $c = curl_init($url);
    curl_setopt_array($c, [
        CURLOPT_CUSTOMREQUEST => $method, CURLOPT_RETURNTRANSFER => true, CURLOPT_FOLLOWLOCATION => false, CURLOPT_TIMEOUT => 60,
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_HEADERFUNCTION => static function ($c, string $line) use (&$h): int {
            if (str_contains($line, ':')) {
                [$k, $v] = explode(':', $line, 2);
                $k = strtolower(trim($k));
                if ($k === 'set-cookie') {
                    $h[$k][] = trim($v);
                } else {
                    $h[$k] = trim($v);
                }
            }
            return strlen($line);
        },
    ]);
    if ($body !== null) {
        curl_setopt($c, CURLOPT_POSTFIELDS, $body);
    }
    if ($jar !== null) {
        curl_setopt_array($c, [CURLOPT_COOKIEFILE => $jar, CURLOPT_COOKIEJAR => $jar]);
    }
    $out = curl_exec($c);
    $status = (int)curl_getinfo($c, CURLINFO_RESPONSE_CODE);
    curl_close($c);
    return [$status, $h, is_string($out) ? $out : ''];
}

$fails = 0;
$passed = 0;
$ngList = [];
function check(string $id, string $name, bool $ok, mixed $detail = ''): void
{
    global $fails, $passed, $ngList;
    $ok ? $passed++ : $fails++;
    $line = ($ok ? 'ok    ' : 'NG    ') . "[$id] $name" . ($ok ? '' : ' :: ' . substr(is_string($detail) ? $detail : json_encode($detail, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 0, 600));
    if (!$ok) {
        $ngList[] = $line;
    }
    echo $line, "\n";
}

/**
 * 印 $mark を含む「実行できる形」を DOM から探す。見つかったものの説明の配列(空なら安全)。
 * $raw は送った文字列そのもの(エスケープされずに出ていれば見つけたことにする)。
 */
function xssFound(string $html, string $mark, ?string $raw = null): array
{
    $found = [];
    if ($raw !== null && preg_match('/[<>"\']/', $raw) && str_contains($html, $raw)) {
        $found[] = 'raw payload reflected verbatim';
    }
    if (!str_contains($html, $mark)) {
        return $found;
    }
    $d = new DOMDocument();
    libxml_use_internal_errors(true);
    $d->loadHTML('<?xml encoding="utf-8">' . $html, LIBXML_NOERROR | LIBXML_NOWARNING);
    libxml_clear_errors();
    // meta・link・title は、印が content などの属性の値や文字として入るだけなら安全(下の属性の検査で見る)
    $danger = ['script', 'iframe', 'object', 'embed', 'base', 'frame', 'frameset', 'applet', 'style', 'svg', 'math', 'template'];
    foreach ($d->getElementsByTagName('*') as $el) {
        $tag = strtolower($el->tagName);
        if (str_contains($tag, strtolower($mark))) {
            $found[] = "element <$tag>";
        }
        if (in_array($tag, $danger, true) && str_contains($d->saveHTML($el), $mark)) {
            $found[] = "<$tag> containing the mark";
        }
        if ($tag === 'meta' && strtolower($el->getAttribute('http-equiv')) === 'refresh' && str_contains($el->getAttribute('content'), $mark)) {
            $found[] = 'meta refresh containing the mark';
        }
        foreach ($el->attributes as $a) {
            $n = strtolower($a->name);
            $v = $a->value;
            if (str_contains($n, strtolower($mark))) {
                $found[] = "attribute name $n on <$tag>";
            }
            if (!str_contains($v, $mark)) {
                continue;
            }
            if (str_starts_with($n, 'on')) {
                $found[] = "$n on <$tag>";
            }
            $u = strtolower(preg_replace('/[\x00-\x20\x7F]+/', '', html_entity_decode($v)) ?? '');
            if (in_array($n, ['href', 'src', 'action', 'formaction', 'xlink:href', 'data', 'poster', 'background', 'srcdoc', 'srcset'], true)
                && (str_starts_with($u, 'javascript:') || str_starts_with($u, 'vbscript:') || str_starts_with($u, 'data:text') || $n === 'srcdoc')) {
                $found[] = "$n=\"$v\" on <$tag>";
            }
            if ($n === 'style' && preg_match('/expression\(|javascript:|url\(/i', $v)) {
                $found[] = "style=\"$v\" on <$tag>";
            }
        }
    }
    return array_values(array_unique($found));
}

/** DB の誤りの文やパスワードのハッシュが応答に出ていないか */
function leaks(string $body): array
{
    $out = [];
    foreach (['SQLSTATE', 'SQLITE_', 'syntax error', 'PDOException', 'near "', 'unrecognized token', 'no such column', 'no such table', 'Uncaught', 'Fatal error'] as $w) {
        if (strpos($body, $w) !== false) {
            $out[] = $w;
        }
    }
    if (preg_match('/\$2[aby]\$\d\d\$|\$argon2/', $body)) {
        $out[] = 'password hash';
    }
    return $out;
}

// 判定そのものの確かめ(陽性対照): 危ない形は必ず見つけ、エスケープ済みは見逃す
$ctl = [
    '<p><script>alert("MK1")</script></p>' => true, '<img src=x onerror=alert("MK1")>' => true, '<input value="" autofocus onfocus="alert(\'MK1\')">' => true,
    '<a href="javascript:alert(\'MK1\')">x</a>' => true, '<a href=" JaVa&#x09;Script:alert(\'MK1\')">x</a>' => true, '<svg onload=alert("MK1")>' => true,
    '<p>&lt;script&gt;alert("MK1")&lt;/script&gt;</p>' => false, '<input value="&quot; onfocus=&quot;alert(\'MK1\')">' => false,
    '<meta name="description" content="&lt;script&gt;MK1">' => false, '<a href="/search?q=javascript%3AMK1">x</a>' => false,
];
$bad = [];
foreach ($ctl as $html => $want) {
    if ((xssFound($html, 'MK1') !== []) !== $want) {
        $bad[] = $html;
    }
}
check('0-0', '判定の確かめ(危ない形 6 つを見つけ、安全な形 4 つを見逃す)', $bad === [], $bad);

$csrf = static fn(string $b): string => preg_match('/name="_csrf" value="([0-9a-f]+)"/', $b, $m) ? $m[1] : '';
$jar = "$tmp/cookies.txt";
$browser = static function (string $method, string $path, ?array $data = null) use ($H, $jar): array {
    return http($method, $H . $path, $data === null ? null : http_build_query($data), $data === null ? [] : ['Content-Type: application/x-www-form-urlencoded'], $jar);
};
/** GET でフォームを開き、CSRF を付けて POST する */
$post = static function (string $path, array $data) use ($browser, $csrf): array {
    [, , $b] = $browser('GET', $path);
    return $browser('POST', $path, ['_csrf' => $csrf($b)] + $data);
};
$pub = static fn(string $path): array => http('GET', $H . $path);

echo "server: {$H} (copy: {$tmp}。終わっても残す)\n";
[, , $b] = $browser('GET', "$admin/login");
[$s, $h] = $browser('POST', "$admin/login", ['_csrf' => $csrf($b), 'log' => $user, 'pwd' => $pass]);
check('0-1', 'ログイン(テスト用のユーザー)', $s === 303, [$s, $h['location'] ?? '']);
// E-3 は先に確かめる(あとのテストでログインの失敗を重ねると、試行回数の制限で入れなくなるため)
[, $h0, $b] = http('GET', "$H$admin/login", null, [], "$tmp/cookies-e.txt");
[, $h] = http('POST', "$H$admin/login", http_build_query(['_csrf' => $csrf($b), 'log' => $user, 'pwd' => $pass]), ['Content-Type: application/x-www-form-urlencoded'], "$tmp/cookies-e.txt");
$cks = array_merge((array)($h0['set-cookie'] ?? []), (array)($h['set-cookie'] ?? []));
$bad = array_filter($cks, static fn($c) => stripos($c, 'httponly') === false || stripos($c, 'samesite=lax') === false);
check('E-3', 'セッションの Cookie(ログイン前・ログイン後の作り直し)は HttpOnly・SameSite=Lax', count($cks) >= 2 && $bad === [], $cks);
check('E-3b', 'ログインの前後でセッション ID が変わる(セッション固定の対策)', count($cks) >= 2 && strtok($cks[0], ';') !== strtok(end($cks), ';'), $cks);

// ---- 骨組み(MCP の道具。攻撃の文字列は入れない)
[$s, , $b] = $post("$admin/ai-access", ['do' => 'create', 'name' => 'security harness']);
$key = preg_match('/value="(sp_[0-9a-f]{12}_[0-9a-f]{48})"/', $b, $m) ? $m[1] : '';
$post("$admin/ai-access", ['do' => 'rules', 'enabled' => '1', 'publish' => '1', 'categories' => '1', 'uploads' => '1', 'structure' => '1']);
$n = 0;
$tool = static function (string $name, array $args = []) use ($H, $admin, &$n, &$key): array {
    [, , $b] = http('POST', "$H$admin/mcp", json_encode(['jsonrpc' => '2.0', 'id' => ++$n, 'method' => 'tools/call', 'params' => ['name' => $name, 'arguments' => (object)$args]]),
        ['Content-Type: application/json', 'Accept: application/json, text/event-stream', "Authorization: Bearer $key"]);
    $r = json_decode($b, true);
    return [json_decode($r['result']['content'][0]['text'] ?? 'null', true), $r['result']['isError'] ?? true];
};
$ok = static fn(array $r): bool => ($r[0]['ok'] ?? false) === true && !$r[1];
$fx = [];
$fx[] = $ok($tool('create_node', ['kind' => 'dir', 'slug' => 'ramen', 'title' => 'Ramen']));
$fx[] = $ok($tool('create_node', ['parent' => 'ramen', 'kind' => 'list', 'slug' => 'shops', 'title' => 'Ramen Shops']));
$opt = static fn(array $vs): array => array_map(static fn($v) => ['value' => $v, 'label' => ucfirst($v)], $vs);
$fx[] = $ok($tool('save_field', ['list' => 'ramen/shops', 'key' => 'area', 'label' => 'Area', 'input' => 'select', 'options' => $opt(['station', 'downtown']), 'searchable' => true]));
$fx[] = $ok($tool('save_field', ['list' => 'ramen/shops', 'key' => 'note', 'label' => 'Note', 'input' => 'text']));
$fx[] = $ok($tool('save_field', ['list' => 'ramen/shops', 'key' => 'website', 'label' => 'Website', 'input' => 'text']));
$fx[] = $ok($tool('save_field', ['list' => 'ramen/shops', 'key' => 'photo', 'label' => 'Photo', 'input' => 'image']));
$fx[] = $ok($tool('save_field', ['list' => 'ramen/shops', 'key' => 'extra', 'label' => 'Extra', 'input' => 'html']));
foreach ([['Alpha Shoyu', 'alpha', 'station'], ['Beta Miso', 'beta', 'downtown'], ['Gamma Shio', 'gamma', 'station']] as [$t, $sl, $ar]) {
    $fx[] = $ok($tool('save_record', ['list' => 'ramen/shops', 'title' => $t, 'slug' => $sl, 'status' => 'publish', 'body_html' => "<p>$t is a test shop.</p>", 'fields' => ['area' => $ar]]));
}
$fx[] = $ok($tool('save_field', ['list' => 'articles/articles', 'key' => 'source', 'label' => 'Data Source', 'input' => 'text']));
$fx[] = $ok($tool('save_field', ['list' => 'articles/articles', 'key' => 'view', 'label' => 'Page Type', 'input' => 'select', 'options' => [['value' => 'detail', 'label' => 'Detail page'], ['value' => 'search', 'label' => 'Search page']]]));
$fx[] = $ok($tool('save_category', ['list' => 'articles/articles', 'name' => 'Ramen', 'slug' => 'ramen']));
// 詳細ページのテンプレート: 項目を本文・属性(href・src)に差し込む
$fx[] = $ok($tool('save_record', ['list' => 'articles/articles', 'title' => 'Ramen Shop', 'slug' => 'shop', 'status' => 'publish', 'categories' => ['ramen'],
    'body_html' => '<h2>{{title}}</h2><p class="note">{{fields.note}}</p><p><a href="{{fields.website}}">site</a></p><p><img src="{{fields.photo}}" alt=""></p><div>{{fields.extra}}</div>{{body}}',
    'fields' => ['source' => 'ramen/shops', 'view' => 'detail']]));
$fx[] = $ok($tool('save_record', ['list' => 'articles/articles', 'title' => 'Ramen Search', 'slug' => 'search', 'status' => 'publish', 'categories' => ['ramen'],
    'body_html' => '<p>Found {{total}} for {{q}}</p>{{search_form}}{{#items}}<p class="hit"><a href="{{url}}">{{title}}</a> {{fields.note}}</p>{{/items}}{{pager}}',
    'fields' => ['source' => 'ramen/shops', 'view' => 'search']]));
// サイトの設定(メニュー)
$fx[] = $ok($tool('create_node', ['kind' => 'dir', 'slug' => 'site', 'title' => 'Site']));
$fx[] = $ok($tool('create_node', ['parent' => 'site', 'kind' => 'scalar', 'slug' => 'settings', 'title' => 'Settings']));
$fx[] = $ok($tool('save_field', ['list' => 'site/settings', 'key' => 'menu', 'label' => 'Menu', 'input' => 'textarea']));
$fx[] = $ok($tool('save_field', ['list' => 'site/settings', 'key' => 'site_name', 'label' => 'Site name', 'input' => 'text']));
$fx[] = $ok($tool('save_field', ['list' => 'site/settings', 'key' => 'copyright', 'label' => 'Copyright', 'input' => 'text']));
check('0-2', 'テスト用の骨組み(MCP の道具で作る)', $key !== '' && !in_array(false, $fx, true), $fx);

$listId = static function (string $vdb, string $list) use ($pdo): int {
    $st = $pdo->prepare("SELECT l.id FROM records l JOIN records v ON l.parent_id = v.id WHERE l.kind IN ('list','scalar') AND l.slug = ? AND v.slug = ?");
    $st->execute([$list, $vdb]);
    $v = (int)$st->fetchColumn();
    $st->closeCursor(); // 開いたままだと読み取りのロックが残り、サイトの書き込みが database is locked になる
    return $v;
};
$shops = $listId('ramen', 'shops');
$articles = $listId('articles', 'articles');
$settings = $listId('site', 'settings');
$catRamen = (int)$pdo->query("SELECT id FROM categories WHERE slug = 'ramen'")->fetchColumn();
$recId = static function (int $list, string $slug) use ($pdo): int {
    $st = $pdo->prepare("SELECT id FROM records WHERE parent_id = ? AND slug = ? AND kind = 'item'");
    $st->execute([$list, $slug]);
    $v = (int)$st->fetchColumn();
    $st->closeCursor();
    return $v;
};
$before = [
    'tables' => $pdo->query("SELECT group_concat(name, ',') FROM (SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name)")->fetchColumn(),
    'users' => (int)$pdo->query('SELECT COUNT(*) FROM users')->fetchColumn(),
];

// ---- 攻撃の文字列。{M} はテストごとの印に置き換える
$PAY = [
    'script' => '<script>alert("{M}")</script>',
    'img' => '<img src=x onerror=alert("{M}")>',
    'svg' => '<svg/onload=alert("{M}")>',
    'dq' => '" autofocus onfocus="alert(\'{M}\')" x="',
    'sq' => "' autofocus onfocus='alert(\"{M}\")' x='",
    'close' => '</textarea></title></script><script>alert("{M}")</script>',
    'js' => 'javascript:alert("{M}")',
];
$seq = 0;
$mk = static function (string $kind) use ($PAY, &$seq): array {
    $m = 'XSS' . ++$seq . 'Q' . bin2hex(random_bytes(3));
    return [$m, str_replace('{M}', $m, $PAY[$kind])];
};
$expectSafe = static function (string $id, string $name, array $resp, string $mark, ?string $raw) {
    [$s, , $b] = $resp;
    $f = xssFound($b, $mark, $raw);
    check($id, $name, $s < 500 && $f === [] && leaks($b) === [], ['status' => $s, 'found' => $f, 'leaks' => leaks($b)]);
};

// ================================================================ A. 反射型 XSS(公開側)
echo "-- A. 反射型 XSS(公開側の検索)\n";
foreach (['script', 'img', 'dq', 'sq', 'close'] as $k) {
    [$m, $p] = $mk($k);
    $expectSafe("A-1/$k", "サイト内検索 /search?q= ($k)", $pub('/search?q=' . rawurlencode($p)), $m, $p);
    [$m, $p] = $mk($k);
    $expectSafe("A-2/$k", "検索ページ /ramen/search?q= ($k)", $pub('/ramen/search?q=' . rawurlencode($p)), $m, $p);
}
[$m, $p] = $mk('dq');
$expectSafe('A-3', '検索ページの絞り込みに選択肢に無い値 (?area=)', $pub('/ramen/search?area=' . rawurlencode($p)), $m, $p);
[$m, $p] = $mk('dq');
$expectSafe('A-4', '知らない名前のクエリ (?"><script>…=1)', $pub('/ramen/search?' . rawurlencode($p) . '=1&q=a'), $m, $p);
[$m, $p] = $mk('script');
$r = $pub('/search?q[]=' . rawurlencode($p) . '&q[x]=1');
$expectSafe('A-5', 'q を配列で送る (q[]=)', $r, $m, $p);
[$m, $p] = $mk('dq');
$r = $pub('/search?q=ramen&page=' . rawurlencode($p));
$expectSafe('A-6', 'page に文字 (page=")…)', $r, $m, $p);
[$m, $p] = $mk('dq');
$r = $pub('/ramen/search?q=a&page=' . rawurlencode('1' . $p));
$expectSafe('A-7', '検索ページの page に文字', $r, $m, $p);
[$m, $p] = $mk('script');
[$s, , $b] = $pub('/' . rawurlencode($p));
check('A-8', 'パスに攻撃の文字列 → 404 でパスを出さない', $s === 404 && xssFound($b, $m, $p) === [], [$s, xssFound($b, $m, $p)]);
[$m, $p] = $mk('dq');
[$s, , $b] = $pub('/ramen/' . rawurlencode($p));
check('A-9', '/ramen/<攻撃の文字列> → 404', $s === 404 && xssFound($b, $m, $p) === [], [$s, xssFound($b, $m, $p)]);
[$s, $h] = $pub('/ramen/?q=' . rawurlencode('"><script>x</script>'));
check('A-10', '末尾 / の転送で Location にクエリを出しても改行が入らない', $s === 301 && !preg_match('/[\r\n]/', (string)($h['location'] ?? '')), [$s, $h['location'] ?? null]);
[$s, $h] = $pub('/ramen/?q=' . rawurlencode("a\r\nSet-Cookie: evil=1"));
check('A-11', 'ヘッダーの差し込み(CRLF)ができない', !isset($h['set-cookie']) || !preg_grep('/evil=1/', (array)$h['set-cookie']), $h);
// 部分の差し替え(region)の要求でも同じ
[$m, $p] = $mk('img');
$r = http('GET', $H . '/search?q=' . rawurlencode($p), null, ['X-NodePHP-Region: search', 'Accept: text/html']);
$expectSafe('A-12', '部分の差し替えの要求(region)でもエスケープ', $r, $m, $p);

// ================================================================ B. 反射型 XSS(管理画面)
echo "-- B. 反射型 XSS(管理画面)\n";
foreach (['script', 'dq', 'close'] as $k) {
    [$m, $p] = $mk($k);
    $expectSafe("B-1/$k", "レコード一覧の検索 records?s= ($k)", $browser('GET', "$admin/records?list=$shops&s=" . rawurlencode($p)), $m, $p);
}
[$m, $p] = $mk('dq');
$expectSafe('B-2', 'レコード一覧の post_status・cat・paged に文字', $browser('GET', "$admin/records?list=$shops&post_status=" . rawurlencode($p) . '&cat=' . rawurlencode($p) . '&paged=' . rawurlencode($p)), $m, $p);
[$m, $p] = $mk('dq');
$expectSafe('B-3', '編集画面の id・list・owner・draft に文字', $browser('GET', "$admin/edit?list=$shops&id=" . rawurlencode('1' . $p) . '&owner=' . rawurlencode($p) . '&draft=' . rawurlencode($p)), $m, $p);
[$m, $p] = $mk('dq');
$expectSafe('B-4', 'カテゴリー・項目・ディレクトリの画面の edit・list に文字', $browser('GET', "$admin/fields?list=$shops&edit=" . rawurlencode($p)), $m, $p);
$lj = "$tmp/cookies-anon.txt";
foreach (['javascript:alert(1)', '//evil.example/x', 'https://evil.example/', "$admin/../../evil", "$admin\"><script>alert(1)</script>", "/\\evil.example"] as $i => $nx) {
    [, , $b] = http('GET', "$H$admin/login?next=" . rawurlencode($nx), null, [], $lj);
    $f = xssFound($b, 'alert', null);
    $action = preg_match('/<form method="post" action="([^"]*)"/', $b, $mm) ? html_entity_decode($mm[1]) : '';
    $nextBack = preg_match('/next=([^"&]*)/', $action, $mm) ? rawurldecode($mm[1]) : $admin;
    $safeNext = $nextBack === $admin || (preg_match('#^/(?![/\\\\])[\x21-\x7E]*$#', $nextBack) && !str_contains($nextBack, '"') && !str_contains($nextBack, '\\'));
    check("B-5/$i", 'ログインの next に外部・javascript: を入れても戻り先は同じサイトのパス: ' . $nx, $f === [] && $safeNext, [$f, $action]);
}
[$m, $p] = $mk('dq');
[$s, , $b] = http('POST', "$H$admin/login", http_build_query(['_csrf' => $csrf(http('GET', "$H$admin/login", null, [], $lj)[2]), 'log' => substr($p, 0, 64), 'pwd' => 'x']), ['Content-Type: application/x-www-form-urlencoded'], $lj);
check('B-6', 'ログインの失敗でユーザー名を戻す欄がエスケープされる', $s === 200 && xssFound($b, $m, substr($p, 0, 64)) === [], [$s, xssFound($b, $m)]);
[$m, $p] = $mk('dq');
[$s, , $b] = $browser('GET', "$admin/connect?client_id=" . rawurlencode($p) . '&redirect_uri=' . rawurlencode('javascript:alert("' . $m . '")') . '&state=' . rawurlencode($p) . '&response_type=code');
check('B-7', 'コネクターの許可画面にでたらめな client_id・redirect_uri・state', $s < 500 && xssFound($b, $m, $p) === [], [$s, xssFound($b, $m, $p)]);

// ================================================================ C. 格納型 XSS(管理画面で入れて、公開側・管理画面で出す)
echo "-- C. 格納型 XSS\n";
/** 編集画面からレコードを保存して公開する。戻りは [状態, 本文, 新しい id] */
$saveRec = static function (int $list, array $d, int $id = 0) use ($post, $admin, $browser): array {
    $path = $id ? "$admin/edit?id=$id" : "$admin/edit?list=$list";
    [$s, $h, $b] = $post($path, $d + ['do' => 'publish']);
    $nid = preg_match('/[?&]id=(\d+)/', (string)($h['location'] ?? ''), $m) ? (int)$m[1] : $id;
    return [$s, $b, $nid];
};
// C-1 店の題・項目に攻撃の文字列
$marks = [];
$set = [];
foreach (['title' => 'script', 'note' => 'img', 'website' => 'js', 'extra' => 'svg'] as $f => $k) {
    [$marks[$f], $set[$f]] = $mk($k);
}
[$mBody, $pBody] = $mk('img');
$body = '<p>body ' . $pBody . '</p><a href="javascript:alert(\'' . $mBody . '\')">a</a><a href="jav&#x09;ascript:alert(\'' . $mBody . '\')">b</a>'
    . '<iframe src="javascript:alert(\'' . $mBody . '\')"></iframe><div style="background:url(javascript:alert(\'' . $mBody . '\'))">s</div>'
    . '<a href="data:text/html,<script>alert(\'' . $mBody . '\')</script>">d</a><form action="javascript:alert(\'' . $mBody . '\')"><button>f</button></form>'
    . '<math><mtext><table><mglyph><style><img src=x onerror=alert("' . $mBody . '")></style></mglyph></table></mtext></math>'
    . '<noscript><p title="</noscript><img src=x onerror=alert(\'' . $mBody . '\')>"></p></noscript>';
[$s, $b, $evil] = $saveRec($shops, ['title' => $set['title'], 'slug' => 'evil', 'body' => $body,
    'f_area' => 'station', 'f_note' => $set['note'] . ' {{body}} {{fields.website}}', 'f_website' => $set['website'], 'f_extra' => $set['extra'] . '<p onclick="alert(\'' . $marks['extra'] . '\')">x</p>']);
check('C-0', '攻撃の文字列を入れたレコードを管理画面から公開できる(保存の時点で 500 にならない)', $s === 303 && $evil > 0, [$s, substr($b, 0, 300)]);
$pages = [
    '公開: 詳細ページ /ramen/evil' => $pub('/ramen/evil'),
    '公開: 検索ページ /ramen/search?q=' => $pub('/ramen/search?q=' . rawurlencode('XSS')),
    '公開: 検索ページ(絞り込み)' => $pub('/ramen/search?area=station'),
    '公開: サイト内検索' => $pub('/search?q=' . rawurlencode('XSS')),
    '管理: レコード一覧' => $browser('GET', "$admin/records?list=$shops"),
    '管理: 編集画面' => $browser('GET', "$admin/edit?id=$evil"),
    '管理: プレビュー' => $browser('GET', "$admin/preview?id=$evil"),
    '管理: 履歴' => $browser('GET', "$admin/revisions?id=$evil"),
];
$i = 0;
foreach ($pages as $label => $resp) {
    $i++;
    foreach ($marks + ['body' => $mBody] as $f => $m) {
        $expectSafe("C-1/$i/$f", "$label の $f", $resp, $m, $set[$f] ?? $pBody);
    }
}
[, , $b] = $pub('/ramen/evil');
check('C-2', 'テンプレートの差し込みは 1 回だけ(項目の値の {{body}} を展開しない)', str_contains($b, '{{body}}') || str_contains($b, '{{fields.website}}'), substr(strip_tags($b), 0, 300));
check('C-3', 'href="{{fields.website}}" に javascript: を入れても属性が残らない', !preg_match('/href="\s*javascript:/i', $b), preg_match('/<a[^>]*>site<\/a>/', $b, $mm) ? $mm[0] : '');
// C-4 画像の項目
[$m, $p] = $mk('js');
[$s, $b] = $saveRec($shops, ['title' => 'Img test', 'slug' => 'imgtest', 'body' => '<p>x</p>', 'f_photo' => $p]);
check('C-4', '画像の項目に javascript: は保存できない', $s === 200 && str_contains($b, 'image URL'), [$s, xssFound($b, $m, $p)]);
[$m, $p] = $mk('dq');
[$s, $b] = $saveRec($shops, ['title' => 'Img test', 'slug' => 'imgtest', 'body' => '<p>x</p>', 'f_photo' => '/a.jpg' . $p]);
check('C-5', '画像の項目に引用符で属性を閉じる値', $s === 200 ? xssFound($b, $m, $p) === [] : xssFound($pub('/ramen/imgtest')[2], $m, $p) === [], [$s, xssFound($b, $m, $p)]);
[$s, $b] = $saveRec($shops, ['title' => 'Img test2', 'slug' => 'imgtest2', 'body' => '<p>x</p>', 'f_photo' => '//evil.example/x.jpg']);
check('C-6', '画像の項目にスキーム省略の外部 URL(//evil)は保存できない', $s === 200 && str_contains($b, 'image URL'), [$s]);
// C-7 カテゴリーの名前・説明
[$mc, $pc] = $mk('script');
[$md, $pd] = $mk('img');
[$s] = $post("$admin/categories?list=$articles", ['name' => $pc, 'slug' => 'evilcat', 'description' => $pd, 'parent_id' => '0', 'sort' => '0']);
check('C-7', 'カテゴリーの名前・説明に攻撃の文字列を保存', $s === 303, $s);
$cid = (int)$pdo->query("SELECT id FROM categories WHERE slug = 'evilcat'")->fetchColumn();
[$s] = $saveRec($articles, ['title' => 'Evil cat article', 'slug' => 'eca', 'body' => '<p>x</p>', 'categories' => [$cid]]);
foreach (['公開: /evilcat' => $pub('/evilcat'), '公開: /evilcat/eca' => $pub('/evilcat/eca'), '管理: カテゴリー' => $browser('GET', "$admin/categories?list=$articles"),
    '管理: 記事一覧' => $browser('GET', "$admin/records?list=$articles"), '管理: 記事の編集' => $browser('GET', "$admin/edit?list=$articles")] as $label => $resp) {
    $expectSafe('C-7/' . $label, "$label(カテゴリーの名前)", $resp, $mc, $pc);
    $expectSafe('C-7/' . $label, "$label(カテゴリーの説明)", $resp, $md, $pd);
}
// C-8 項目の表示名・選択肢
[$ml, $pl] = $mk('script');
[$mo, $po] = $mk('dq');
[$s] = $post("$admin/fields?list=$shops", ['key' => 'evilopt', 'label' => $pl, 'input' => 'select', 'options' => "v1|$po\n$po|Label2", 'searchable' => '1', 'list_show' => '1', 'sort' => '0']);
check('C-8', '項目の表示名・選択肢に攻撃の文字列を保存', $s === 303 || $s === 200, $s);
foreach (['公開: 検索フォーム' => $pub('/ramen/search'), '管理: 項目' => $browser('GET', "$admin/fields?list=$shops"),
    '管理: 編集画面' => $browser('GET', "$admin/edit?id=$evil"), '管理: 一覧' => $browser('GET', "$admin/records?list=$shops")] as $label => $resp) {
    $expectSafe('C-8/' . $label, "$label(項目の表示名)", $resp, $ml, $pl);
    $expectSafe('C-8/' . $label, "$label(選択肢)", $resp, $mo, $po);
}
// C-9 仮想データベース・リストの名前
[$mv, $pv] = $mk('img');
[$s] = $post("$admin/vdbs", ['slug' => 'evilvdb', 'title' => $pv, 'sort' => '0']);
$vid = (int)$pdo->query("SELECT id FROM records WHERE slug = 'evilvdb' AND kind = 'dir'")->fetchColumn();
[$mL, $pL] = $mk('script');
[$s2] = $post("$admin/dir?id=$vid", ['kind' => 'list', 'slug' => 'evillist', 'title' => $pL, 'sort' => '0', 'has_body' => '1']);
check('C-9', '仮想データベース・リストの名前に攻撃の文字列を保存', $s === 303 && $s2 === 303, [$s, $s2]);
$elist = $listId('evilvdb', 'evillist');
foreach (['ダッシュボード' => $browser('GET', "$admin/"), '仮想データベース' => $browser('GET', "$admin/vdbs"), 'ディレクトリ' => $browser('GET', "$admin/dir?id=$vid"),
    '一覧(パンくず)' => $browser('GET', "$admin/records?list=$elist"), '編集(パンくず)' => $browser('GET', "$admin/edit?list=$elist")] as $label => $resp) {
    $expectSafe('C-9/' . $label, "管理: $label(仮想データベースの名前)", $resp, $mv, $pv);
    $expectSafe('C-9/' . $label, "管理: $label(リストの名前)", $resp, $mL, $pL);
}
// C-10 プロフィールの表示名
[$mp, $pp] = $mk('script');
[$s] = $post("$admin/profile", ['display_name' => $pp, 'current' => '', 'password' => '', 'confirm' => '']);
foreach (['プロフィール' => $browser('GET', "$admin/profile"), 'ダッシュボード' => $browser('GET', "$admin/"), '履歴' => $browser('GET', "$admin/revisions?id=$evil")] as $label => $resp) {
    $expectSafe('C-10/' . $label, "管理: $label(表示名)", $resp, $mp, $pp);
}
// C-11 サイトの設定(メニュー・サイト名・著作権)
[$mn, $pn] = $mk('dq');
[$ms, $ps] = $mk('close');
$menu = "Evil|javascript:alert(\"$mn\")\nEvil2|//evil.example/\nEvil3|/\\evil.example\nEvil4|data:text/html,x$mn\n$pn|/ok\nOK|/ok?x=$pn";
[$s, $h, $b] = $post("$admin/edit?list=$settings", ['title' => 'Settings', 'f_menu' => $menu, 'f_site_name' => $ps, 'f_copyright' => $pn, 'do' => 'publish']);
[, , $b] = $pub('/ramen/alpha');
check('C-11', 'メニューに javascript:・//外部・data: を入れても公開側に出ない', !preg_match('#href="(javascript:|//|/\\\\|data:)#i', $b) && str_contains($b, 'Evil') === false || !preg_match('#href="(javascript:|//|/\\\\|data:)#i', $b), preg_match_all('#<a href="[^"]*"[^>]*>Evil\d?</a>#', $b, $mm) ? $mm[0] : []);
$expectSafe('C-11/name', 'サイト名・著作権・メニューの表示名', [200, [], $b], $ms, $ps);
$expectSafe('C-11/menu', 'メニューの表示名・URL の引用符', [200, [], $b], $mn, $pn);
// C-12 スラッグ
[$s, $b] = $saveRec($shops, ['title' => 'Slug test', 'slug' => '"><script>alert(1)</script>', 'body' => '<p>x</p>']);
check('C-12', 'スラッグに記号は保存できない(または安全な形に直る)', !preg_match('/<script>alert\(1\)/', $b) && (int)$pdo->query("SELECT COUNT(*) FROM records WHERE slug LIKE '%<%'")->fetchColumn() === 0, $s);
// C-13 アップロード
$upload = static function (string $name, string $type, string $data) use ($browser, $admin, $csrf, $tmp, $H, $jar): array {
    [, , $b] = $browser('GET', "$admin/media");
    $f = "$tmp/upload-" . bin2hex(random_bytes(4));
    file_put_contents($f, $data);
    $r = http('POST', "$H$admin/media", ['_csrf' => $csrf($b), 'file' => new CURLFile($f, $type, $name)], [], $jar);
    [, , $after] = $browser('GET', "$admin/media");
    return [$r, $after];
};
$countUploads = static fn(): int => count(glob("$tmp/public_html/assets/uploads/*/*/*.*") ?: []);
$n0 = $countUploads();
[, $after] = $upload('x.svg', 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script></svg>');
check('C-13', 'SVG(スクリプト入り)はアップロードできない', $countUploads() === $n0, $countUploads());
[, $after] = $upload('x.jpg', 'image/jpeg', '<html><script>alert(1)</script></html>');
check('C-14', '中身が HTML のファイル(名前は .jpg)はアップロードできない', $countUploads() === $n0, $countUploads());
[, $after] = $upload('"><img src=x onerror=alert(1)>.png', 'image/png', base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='));
check('C-15', '元のファイル名に攻撃の文字列があっても使わない(保存名はランダム)', $countUploads() === $n0 + 1 && xssFound($after, 'onerror', '"><img src=x onerror=alert(1)>') === [], $countUploads());
$gif = "GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;<script>alert(1)</script>";
$upload('poly.gif', 'image/gif', $gif);
$files = glob("$tmp/public_html/assets/uploads/*/*/*.gif") ?: [];
if ($files) {
    $u = substr($files[0], strlen("$tmp/public_html"));
    [$s, $h] = http('GET', $H . $u);
    check('C-16', 'GIF にスクリプトを混ぜたもの(ポリグロット)は image/gif として出る', str_starts_with((string)($h['content-type'] ?? ''), 'image/gif'), $h['content-type'] ?? null);
} else {
    check('C-16', 'GIF にスクリプトを混ぜたもの(ポリグロット)は受け付けない', true);
}
[$s] = $post("$admin/media", ['do' => 'delete', 'name' => '../../../data/sitepress.sqlite']);
check('C-17', 'メディアの削除でパスの細工(../)は効かない', is_file("$tmp/data/sitepress.sqlite"), $s);

// ================================================================ D. SQL インジェクション
echo "-- D. SQL インジェクション\n";
$SQLI = [
    "' OR '1'='1", "' OR 1=1--", '" OR ""="', "1; DROP TABLE records;--", "') OR ('a'='a",
    "' UNION SELECT login, password_hash FROM users--", "' || (SELECT password_hash FROM users LIMIT 1) || '",
    "\\' OR 1=1 -- ", "1' AND (SELECT COUNT(*) FROM sqlite_master) > 0 --", "%' OR '%'='", "admin'/*", "' AND randomblob(500000000) AND '",
];
$hitCount = static function (string $b): int {
    return preg_match('/Results for “[^”]*”: (\d+)/u', $b, $m) ? (int)$m[1] : -1;
};
foreach ($SQLI as $i => $q) {
    $t0 = microtime(true);
    [$s, , $b] = $pub('/search?q=' . rawurlencode($q));
    $dt = microtime(true) - $t0;
    check("D-1/$i", 'サイト内検索 q=' . $q, $s === 200 && leaks($b) === [] && $hitCount($b) === 0 && $dt < 3, ['status' => $s, 'hits' => $hitCount($b), 'leaks' => leaks($b), 'sec' => round($dt, 2)]);
    [$s, , $b] = $pub('/ramen/search?q=' . rawurlencode($q));
    check("D-2/$i", '検索ページ q=' . $q, $s === 200 && leaks($b) === [] && !str_contains($b, 'class="hit"'), ['status' => $s, 'leaks' => leaks($b)]);
    [$s, , $b] = $pub('/ramen/search?area=' . rawurlencode($q));
    $all = substr_count($b, 'class="hit"');
    check("D-3/$i", '検索ページの絞り込み area=' . $q . '(無視して全件)', $s === 200 && leaks($b) === [], ['status' => $s, 'leaks' => leaks($b), 'hits' => $all]);
    [$s, , $b] = $browser('GET', "$admin/records?list=$shops&s=" . rawurlencode($q));
    check("D-4/$i", '管理: レコード一覧の検索 s=' . $q, $s === 200 && leaks($b) === [] && !str_contains($b, 'Alpha Shoyu'), ['status' => $s, 'leaks' => leaks($b)]);
}
// LIKE のワイルドカードは文字どおり
$saveRec($shops, ['title' => '100% Pure_Test!', 'slug' => 'pct', 'body' => '<p>x</p>']);
foreach (['%' => 1, '_' => 1, '!' => 1, '%%' => 0, '__' => 0, '!%' => 0, '\\' => 0] as $q => $want) {
    [$s, , $b] = $pub('/search?q=' . rawurlencode($q));
    check('D-5/' . $q, "LIKE のワイルドカード q=$q は文字どおり(期待 $want 件)", $s === 200 && $hitCount($b) === $want, ['status' => $s, 'hits' => $hitCount($b)]);
}
// 数値の引数
foreach (["$shops OR 1=1", "$shops UNION SELECT 1", "-1", "0x10", "1e3", "$shops;DROP TABLE users", "99999999999999999999"] as $i => $v) {
    [$s, , $b] = $browser('GET', "$admin/records?list=" . rawurlencode($v) . "&cat=" . rawurlencode("1 OR 1=1") . '&paged=' . rawurlencode("1;--"));
    check("D-6/$i", "管理: 数値の引数 list=$v", $s < 500 && leaks($b) === [], [$s, leaks($b)]);
}
foreach (["1 OR 1=1", "1) OR (1=1", "-1 UNION SELECT 1"] as $i => $v) {
    [$s, , $b] = $browser('GET', "$admin/edit?id=" . rawurlencode($v));
    check("D-7/$i", "管理: 編集画面 id=$v", $s < 500 && leaks($b) === [], [$s, leaks($b)]);
}
// 一括操作・カテゴリーの指定
$alpha = $recId($shops, 'alpha');
[$s] = $post("$admin/records?list=$shops", ['action' => 'trash', 'post' => ["$alpha OR 1=1", "0) OR (1=1", '1; DELETE FROM records']]);
$live = (int)$pdo->query("SELECT COUNT(*) FROM records WHERE kind = 'item' AND status = 'trash'")->fetchColumn();
check('D-8', '一括操作の post[] に SQL の断片 → 何もゴミ箱に入らない', $s === 303 && $live === 0, [$s, $live]);
[$s] = $post("$admin/records?list=$shops", ['row' => "trash:$alpha OR 1=1"]);
$live = (int)$pdo->query("SELECT COUNT(*) FROM records WHERE kind = 'item' AND status = 'trash'")->fetchColumn();
check('D-9', '行の操作 row=trash:<id> OR 1=1 → 何もゴミ箱に入らない', $live === 0, [$s, $live]);
[$s, $b] = $saveRec($articles, ['title' => 'Cat inj', 'slug' => 'catinj', 'body' => '<p>x</p>', 'categories' => ["$catRamen OR 1=1", "1) OR (1=1", "x'--"]]);
$cnt = (int)$pdo->query("SELECT COUNT(*) FROM record_categories rc JOIN records r ON r.id = rc.record_id WHERE r.slug = 'catinj'")->fetchColumn();
check('D-10', '記事の categories[] に SQL の断片 → 関係ができない・500 にならない', $s < 500 && $cnt === 0 && leaks($b) === [], [$s, $cnt, leaks($b)]);
// 名前が列名・表名になるもの(項目の key・スラッグ)
foreach (['a"; DROP TABLE records;--', "x' OR '1'='1", 'id', 'title) --', 'sort"', 'published_at', 'created_at', 'updated_at'] as $i => $k) {
    [$s, , $b] = $post("$admin/fields?list=$shops", ['key' => $k, 'label' => "Inj$i", 'input' => 'text', 'sort' => '0']);
    $st = $pdo->prepare('SELECT COUNT(*) FROM fields WHERE label = ?');
    $st->execute(["Inj$i"]);
    $added = (int)$st->fetchColumn();
    $st->closeCursor();
    check("D-11/$i", "項目の key=$k は保存できない(SQL の記号・予約語・固定の列の名前と重なる名前)", $added === 0 && leaks($b) === [], [$s, $added, leaks($b)]);
}
[$s, , $bf] = $post("$admin/fields?list=$shops", ['key' => 'f001', 'label' => 'InjF', 'input' => 'text', 'sort' => '0']);
$col = (string)$pdo->query("SELECT col FROM fields WHERE label = 'InjF'")->fetchColumn();
if (!preg_match('/^f\d{3}$/', $col)) {
    check('D-11/f001', '項目の key=f001(名前として使えるはず)を保存できる', false, [$s, preg_match_all('/class="(?:field-error|error-message|form-error)[^"]*">([^<]*)/', $bf, $mm) ? $mm[1] : substr(strip_tags($bf), 0, 300)]);
    $col = 'f001';
}
$saveRec($shops, ['title' => 'F001 test', 'slug' => 'f001test', 'body' => '<p>x</p>', 'f_f001' => 'via-key-f001']);
$row = $pdo->query("SELECT f001, $col AS mine FROM records WHERE slug = 'f001test'")->fetch(PDO::FETCH_ASSOC);
check('D-11/f001', '項目の key=f001 は名前としてだけ使われ、値は割り当てた列に入る(実の列 f001 は書き換えない)', $col !== '' && $col !== 'f001' && ($row['mine'] ?? '') === 'via-key-f001' && ($row['f001'] ?? null) !== 'via-key-f001', [$col, $row]);
foreach (["x' OR '1'='1", 'a;DROP TABLE users', '../etc'] as $i => $sl) {
    [$s, , $b] = $post("$admin/categories?list=$articles", ['name' => 'Inj', 'slug' => $sl, 'parent_id' => '0', 'sort' => '0']);
    check("D-12/$i", "カテゴリーの slug=$sl は保存できない", (int)$pdo->query("SELECT COUNT(*) FROM categories WHERE name = 'Inj'")->fetchColumn() === 0 && leaks($b) === [], [$s, leaks($b)]);
}
// 格納された文字列が後で SQL に混ざらない(二次的なインジェクション)
[$s, $b, $sid] = $saveRec($shops, ['title' => "x' OR '1'='1", 'slug' => 'second', 'body' => "<p>'); DELETE FROM records; --</p>", 'f_note' => "' OR 1=1--"]);
[$s2, , $b2] = $pub('/ramen/second');
[$s3, , $b3] = $browser('GET', "$admin/records?list=$shops&s=" . rawurlencode("x' OR"));
check('D-13', "引用符入りの題・本文を保存して表示・検索しても壊れない(二次)", $s === 303 && $s2 === 200 && str_contains($b2, 'x&#039; OR &#039;1&#039;=&#039;1') | str_contains($b2, "x' OR") && $s3 === 200 && str_contains($b3, 'second'), [$s, $s2, $s3]);
// ログイン(最後に。失敗は 5 回で止まるので 4 回まで)
$lj2 = "$tmp/cookies-login.txt";
foreach (["$user'--", "' OR '1'='1", "$user' OR '1'='1'--", "\" OR \"\"=\""] as $i => $lg) {
    [, , $b] = http('GET', "$H$admin/login", null, [], $lj2);
    [$s, $h, $b] = http('POST', "$H$admin/login", http_build_query(['_csrf' => $csrf($b), 'log' => $lg, 'pwd' => "' OR '1'='1"]), ['Content-Type: application/x-www-form-urlencoded'], $lj2);
    check("D-14/$i", "ログインのユーザー名 $lg ・パスワード ' OR '1'='1 で入れない", $s === 200 && str_contains($b, 'incorrect') && leaks($b) === [], [$s, $h['location'] ?? '', leaks($b)]);
}
// DB が壊れていない
$after = [
    'tables' => $pdo->query("SELECT group_concat(name, ',') FROM (SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name)")->fetchColumn(),
    'users' => (int)$pdo->query('SELECT COUNT(*) FROM users')->fetchColumn(),
];
check('D-15', '表の一覧・ユーザーの数が変わらない', $before === $after, [$before, $after]);
check('D-16', 'PRAGMA integrity_check', $pdo->query('PRAGMA integrity_check')->fetchColumn() === 'ok');
check('D-17', 'お店 3 軒は残っている', (int)$pdo->query("SELECT COUNT(*) FROM records WHERE parent_id = $shops AND slug IN ('alpha','beta','gamma') AND status = 'publish'")->fetchColumn() === 3);

// ================================================================ E. 守りの土台
echo "-- E. 守りの土台(ヘッダー・Cookie・CSRF)\n";
[$s, $h] = $pub('/search?q=a');
check('E-1', 'X-Content-Type-Options: nosniff・X-Frame-Options: DENY', ($h['x-content-type-options'] ?? '') === 'nosniff' && ($h['x-frame-options'] ?? '') === 'DENY', $h);
// E-2 CSP(2026-12-06 追加): 全ページに付き、インラインの script は応答ごとの nonce の付いたものだけ。on* のイベント属性は使わない
$cspProblems = static function (array $resp): array {
    [$st, $hd, $bd] = $resp;
    $csp = (string)($hd['content-security-policy'] ?? '');
    $bad = [];
    if (!preg_match("/script-src 'self' 'nonce-([A-Za-z0-9_-]{16,})'/", $csp, $m) || str_contains($csp, 'unsafe-inline\'; img') && preg_match("/script-src[^;]*unsafe-inline/", $csp)) {
        return ["CSP: $csp"];
    }
    $nonce = $m[1];
    $d = new DOMDocument();
    @$d->loadHTML('<?xml encoding="UTF-8">' . $bd, LIBXML_NOERROR);
    foreach ($d->getElementsByTagName('script') as $sc) {
        if ($sc->getAttribute('src') === '' && $sc->getAttribute('nonce') !== $nonce) {
            $bad[] = 'inline script without the nonce: ' . substr($sc->textContent, 0, 60);
        }
    }
    foreach ((new DOMXPath($d))->query('//@*[starts-with(name(), "on")]') as $at) {
        $bad[] = 'event attribute ' . $at->nodeName . ' on <' . $at->parentNode->nodeName . '>';
    }
    return $bad;
};
foreach (['公開: トップ' => $pub('/'), '公開: 検索' => $pub('/search?q=a'), '公開: 検索ページ' => $pub('/ramen/search?q=a'), '公開: 詳細' => $pub('/ramen/alpha'),
          '公開: 404' => $pub('/no-such-page'), '管理: ログイン' => http('GET', "$H$admin/login"), '管理: ダッシュボード' => $browser('GET', "$admin/"),
          '管理: レコード' => $browser('GET', "$admin/records?list=$shops"), '管理: 項目' => $browser('GET', "$admin/fields?list=$shops"),
          '管理: メディア' => $browser('GET', "$admin/media"), '管理: AI の入口' => $browser('GET', "$admin/ai-access"), '管理: プロフィール' => $browser('GET', "$admin/profile")] as $label => $resp) {
    $pr = $cspProblems($resp);
    check('E-2', "CSP: $label(nonce の無いインライン script・on* 属性なし)", $pr === [], $pr);
}
[$s] = $browser('POST', "$admin/profile", ['display_name' => 'no token']);
check('E-4', 'CSRF トークンなしの POST は 403', $s === 403, $s);
[, , $b] = $browser('GET', "$admin/profile");
[$s] = http('POST', "$H$admin/profile", http_build_query(['_csrf' => $csrf($b), 'display_name' => 'x']), ['Content-Type: application/x-www-form-urlencoded', 'Origin: https://evil.example'], $jar);
check('E-5', '別のサイトの Origin からの POST は 403', $s === 403, $s);
[$s] = http('GET', "$H$admin/records?list=$shops");
check('E-6', 'ログインしていなければ管理画面はログインへ転送', $s === 302, $s);
[$s, $h] = $browser('GET', "$admin/records?list=$shops");
check('E-7', '管理画面は Cache-Control: no-store', str_contains((string)($h['cache-control'] ?? ''), 'no-store'), $h['cache-control'] ?? null);
foreach (['/sitepress/config.php', '/sitepress/lib/db/config.ts', '/sitepress/schema.nodephp', '/sitepress/TEST.md'] as $i => $u) {
    // 組み込みサーバーは .htaccess を読まないので、手元の Apache(http://127.0.0.1。読むだけの GET)で確かめる
    [$s, , $b] = http('GET', 'http://127.0.0.1' . $u);
    check("E-8/$i", "Apache: ソース $u は 403/404 で中身を返さない", in_array($s, [403, 404], true) && !str_contains($b, '<?php') && !str_contains($b, 'datasource') && !str_contains($b, 'model Record'), $s);
}

// ================================================================ G. 不正な数値・壊れた状態で 500 にしない(2026-12-06 追加。ZAP の 2 回目の検査で見つけた 500 から)
echo "-- G. 不正な数値・壊れた状態で 500 にしない\n";
// 判定は「500 でない」ではなく「200〜499」(接続が切れた 0 を合格にしない)
// G-1 ai-access の取り消し・接続を閉じる: id が数字でない・Infinity でも「見つからない」(以前は NaN を DB に渡して 500)
foreach (['abc', '1e999', 'Infinity', '-1', '0', '1.5', ''] as $i => $v) {
    [$s] = $post("$admin/ai-access", ['do' => 'revoke', 'id' => $v]);
    [$s2] = $post("$admin/ai-access", ['do' => 'close', 'id' => $v]);
    check("G-1/$i", "ai-access の revoke・close に id=" . json_encode($v) . " → 500 にしない", $s === 303 && $s2 === 303, [$s, $s2]);
}
// G-2 並び順(sort)・親(parent_id)に Infinity・数字でない値(以前は Infinity が DB に渡って例外になり得た)
foreach (['1e999', 'abc', '-1e999', '99999999999999999999'] as $i => $v) {
    [$s] = $post("$admin/vdbs", ['slug' => "gvdb$i", 'title' => "G vdb $i", 'sort' => $v]);
    [$s2] = $post("$admin/fields?list=$shops", ['key' => "gnum$i", 'label' => "G $i", 'input' => 'text', 'sort' => $v]);
    [$s3] = $post("$admin/categories?list=$articles", ['name' => "G cat $i", 'slug' => "gcat$i", 'parent_id' => $v, 'sort' => $v]);
    [$s4] = $post("$admin/dir?id=$vid", ['kind' => 'list', 'slug' => "glist$i", 'title' => "G list $i", 'sort' => $v, 'has_body' => '1']);
    check("G-2/$i", "sort・parent_id=" . json_encode($v) . "(vdbs・fields・categories・dir)→ 500 にしない", array_filter([$s, $s2, $s3, $s4], static fn($x) => $x < 200 || $x >= 500) === [], [$s, $s2, $s3, $s4]);
}
// G-3 レコードの保存: id・list_id が数字でない・Infinity
foreach (['1e999', 'abc'] as $i => $v) {
    [, , $b] = $browser('GET', "$admin/edit?list=$shops");
    [$s] = $browser('POST', "$admin/edit?list=$shops", ['_csrf' => $csrf($b), 'id' => $v, 'list_id' => $v, 'title' => 'G rec', 'slug' => "grec$i", 'do' => 'draft']);
    check("G-3/$i", "レコードの保存に id・list_id=" . json_encode($v) . " → 500 にしない", $s >= 200 && $s < 500, $s);
}
// G-5 とても長いパスワード(ZAP の 3 回目の BufferOverflow で、プロフィールの今のパスワードに 2,000 文字超を送られて 500 になった。auth は 1024 バイトまで)
$long = str_repeat('A', 2100);
[, , $b] = $browser('GET', "$admin/profile");
[$s, , $b] = $browser('POST', "$admin/profile", ['_csrf' => $csrf($b), 'display_name' => 'Admin', 'current' => $long, 'password' => 'G5-newpass-x', 'confirm' => 'G5-newpass-x']);
check('G-5/1', 'プロフィールの今のパスワードに 2,100 文字 → 200 で「違う」と出す(パスワードは変わらない)', $s === 200 && str_contains($b, 'The current password is not correct'), $s);
[, , $b] = $browser('GET', "$admin/profile");
[$s, , $b] = $browser('POST', "$admin/profile", ['_csrf' => $csrf($b), 'display_name' => 'Admin', 'current' => $pass, 'password' => $long, 'confirm' => $long]);
check('G-5/2', '新しいパスワードに 2,100 文字 → 200 で「長すぎる」と出す', $s === 200 && str_contains($b, '72 bytes or fewer'), $s);

// ================================================================ F. アクセス制御・認証・SSRF
echo "-- F. アクセス制御・認証・SSRF\n";
$login = static function (string $jarFile, string $lg, string $pw) use ($H, $admin, $csrf): array {
    [, , $b] = http('GET', "$H$admin/login", null, [], $jarFile);
    return http('POST', "$H$admin/login", http_build_query(['_csrf' => $csrf($b), 'log' => $lg, 'pwd' => $pw]), ['Content-Type: application/x-www-form-urlencoded'], $jarFile);
};
// G-5/3(ログインの手順を使うのでここで行う。下で試行回数の記録を消す)
[$s, , $b] = $login("$tmp/cookies-g5.txt", 'nosuchuser_g5', $long);
// ここまでのテストで同じ IP の失敗が重なっているので、「違う」か「回数の制限」のどちらかが出ればよい(500 にしないことを見る)
check('G-5/3', 'ログインのパスワードに 2,100 文字 → 200 で「違う」か「回数の制限」を出す', $s === 200 && (str_contains($b, 'The user name or password is incorrect') || str_contains($b, 'Too many failed attempts')), $s);
// ここまでのテストでログインの失敗を重ねている(試行回数は IP ごとにも数える)。F の頭で写しの記録だけを消す
foreach (glob("$tmp/data/auth/*.json") ?: [] as $f) {
    unlink($f);
}
// ---- F-1 公開側から下書き・ゴミ箱・下書きの版が見えない
$saveRec($shops, ['title' => 'Secret Draft Shop', 'slug' => 'secretdraft', 'body' => '<p>DRAFTBODY</p>', 'do' => 'draft']);
$trashId = $saveRec($shops, ['title' => 'Trashed Shop', 'slug' => 'trashed', 'body' => '<p>TRASHBODY</p>'])[2];
$post("$admin/records?list=$shops", ['row' => "trash:$trashId"]);
$beta = $recId($shops, 'beta');
$post("$admin/edit?id=$beta", ['title' => 'Beta Miso REVISED', 'slug' => 'beta', 'body' => '<p>REVBODY</p>', 'f_area' => 'downtown', 'do' => 'draft_revision']);
$st = $pdo->prepare('SELECT status FROM records WHERE id = ?');
$st->execute([$recId($shops, 'secretdraft')]);
$draftStatus = $st->fetchColumn();
$st->closeCursor();
check('F-1/0', '準備: 下書き・ゴミ箱・公開中の下書きの版を作る', $draftStatus === 'draft' && (int)$pdo->query("SELECT COUNT(*) FROM records WHERE slug = 'trashed' AND status = 'trash'")->fetchColumn() === 1, [$draftStatus]);
[$s] = $pub('/ramen/secretdraft');
check('F-1/1', '下書きの店の URL は 404', $s === 404, $s);
[$s] = $pub('/ramen/trashed');
check('F-1/2', 'ゴミ箱の店の URL は 404', $s === 404, $s);
$leak = [];
foreach (['/search?q=Secret', '/search?q=DRAFTBODY', '/search?q=Trashed', '/ramen/search?q=Secret', '/ramen/search?q=Trashed', '/ramen/search', '/sitemap.xml', '/ramen'] as $u) {
    [, , $b] = $pub($u);
    // 検索語そのものは画面に出る(「Results for …」)ので、題・URL・本文の別の語で見る
    foreach (['Secret Draft Shop', '/ramen/secretdraft', 'Trashed Shop', '/ramen/trashed', 'Results for “DRAFTBODY”: 1', 'Results for “Trashed”: 1'] as $w) {
        if (str_contains($b, $w)) {
            $leak[] = "$u: $w";
        }
    }
}
check('F-1/3', '検索・検索ページ・サイトマップ・一覧に下書きとゴミ箱が出ない', $leak === [], $leak);
[, , $b] = $pub('/ramen/beta');
[, , $b2] = $pub('/search?q=REVISED');
$revRows = (int)$pdo->query("SELECT COUNT(*) FROM revisions WHERE record_id = $beta AND data LIKE '%REVISED%'")->fetchColumn();
check('F-1/4', '公開中のレコードの下書きの版は、公開側に出ない(公開中の内容のまま)', $revRows > 0 && str_contains($b, 'Beta Miso') && !str_contains($b, 'REVISED') && !str_contains($b, 'REVBODY') && !str_contains($b2, 'Beta Miso REVISED'),
    ['revision rows' => $revRows, 'has title' => str_contains($b, 'Beta Miso'), 'REVISED on page' => str_contains($b, 'REVISED'), 'REVBODY on page' => str_contains($b, 'REVBODY'), 'in search' => str_contains($b2, 'Beta Miso REVISED')]);
[$s, $h] = http('GET', "$H$admin/preview?id=" . $recId($shops, 'secretdraft'));
check('F-1/5', 'ログインしていなければ下書きのプレビューは開けない', $s === 302 && str_contains((string)($h['location'] ?? ''), '/login'), [$s, $h['location'] ?? null]);
// ---- F-2 ログインしていない人は管理画面のどの画面も開けず、POST でも何も変わらない
$bad = [];
foreach (['', '/', '/records?list=' . $shops, '/edit?id=' . $alpha, '/categories?list=' . $articles, '/fields?list=' . $shops, '/vdbs', '/dir?id=' . $vid, '/media', '/profile', '/ai-access', '/revisions?id=' . $alpha, '/preview?id=' . $alpha, '/connect', '/logout', '/nosuchpage'] as $p) {
    [$s, $h, $b] = http('GET', "$H$admin$p");
    // 無い画面は 404(ログインの前に判定。管理画面のパスはどちらにしても / の 302 でわかるので、余分には漏れない)
    $okNo = $p === '/nosuchpage' ? $s === 404 : $s === 302 && str_contains((string)($h['location'] ?? ''), "$admin/login");
    if (!$okNo || str_contains($b, 'At a Glance') || str_contains($b, 'Alpha Shoyu')) {
        $bad[] = [$p, $s];
    }
}
check('F-2/1', 'ログインしていなければ管理画面の 15 画面はすべてログインへ 302(無い画面は 404)・中身を返さない', $bad === [], $bad);
$anon = "$tmp/cookies-anon2.txt";
[, , $b] = http('GET', "$H$admin/login", null, [], $anon); // セッションと CSRF トークンだけ持つ(ログインはしない)
$tok = $csrf($b);
$titleBefore = (string)$pdo->query("SELECT title FROM records WHERE id = $alpha")->fetchColumn();
$res = [];
foreach ([["/edit?id=$alpha", ['title' => 'PWNED', 'slug' => 'alpha', 'body' => '<p>x</p>', 'do' => 'publish']], ["/records?list=$shops", ['row' => "delete:$alpha"]],
    ['/profile', ['display_name' => 'PWNED']], ['/ai-access', ['do' => 'create', 'name' => 'PWNED']], ['/vdbs', ['slug' => 'pwned', 'title' => 'PWNED']]] as [$p, $d]) {
    [$s] = http('POST', "$H$admin$p", http_build_query(['_csrf' => $tok] + $d), ['Content-Type: application/x-www-form-urlencoded'], $anon);
    $res[] = $s;
}
$pwned = (int)$pdo->query("SELECT COUNT(*) FROM records WHERE title = 'PWNED' OR slug = 'pwned'")->fetchColumn() + (int)$pdo->query("SELECT COUNT(*) FROM api_keys WHERE name = 'PWNED'")->fetchColumn()
    + (int)$pdo->query("SELECT COUNT(*) FROM users WHERE display_name = 'PWNED'")->fetchColumn();
check('F-2/2', 'ログインしていない POST(CSRF トークンは正しい)では何も変わらない', $pwned === 0 && (string)$pdo->query("SELECT title FROM records WHERE id = $alpha")->fetchColumn() === $titleBefore, [$res, $pwned]);
$bad = [];
foreach (['/_assets/../config.php', '/_assets/..%2fconfig.php', '/_assets/admin.php', '/_assets/x.js/../../config.php', '/_assets/ADMIN.JS'] as $p) {
    [$s, , $b] = http('GET', "$H$admin$p");
    if ($s === 200 || str_contains($b, '<?php') || str_contains($b, 'admin_path')) {
        $bad[] = [$p, $s];
    }
}
check('F-2/3', '管理画面の CSS・JS の入口からほかのファイルは読めない', $bad === [], $bad);
// ---- F-3 セッション
$bad = [];
foreach (['0123456789abcdefghijklmnopq', str_repeat('a', 26), '../../etc/passwd', '"><script>'] as $sid) {
    [$s] = http('GET', "$H$admin/records?list=$shops", null, ['Cookie: sitepress_sid=' . rawurlencode($sid)]);
    if ($s !== 302) {
        $bad[] = [$sid, $s];
    }
}
check('F-3/1', 'でたらめなセッション ID では入れない', $bad === [], $bad);
[, $h] = http('GET', "$H$admin/login", null, ['Cookie: sitepress_sid=attackerchosen0123456789ab']);
$ck = implode(' ', (array)($h['set-cookie'] ?? []));
check('F-3/2', '外から決めたセッション ID は使われない(strict モード)', !str_contains($ck, 'attackerchosen0123456789ab'), $ck);
$j1 = "$tmp/cookies-f1.txt";
$j2 = "$tmp/cookies-f2.txt";
[$s1] = $login($j1, $user, $pass);
$old = file_get_contents($j1);
[, , $b] = http('GET', "$H$admin/", null, [], $j1);
[$s] = http('POST', "$H$admin/logout", http_build_query(['_csrf' => $csrf($b)]), ['Content-Type: application/x-www-form-urlencoded'], $j1);
file_put_contents($j1, $old); // ログアウトの前の Cookie を使い回す
[$s2] = http('GET', "$H$admin/records?list=$shops", null, [], $j1);
check('F-3/3', 'ログアウトの後、前のセッションの Cookie は使えない', $s1 === 303 && $s === 303 && $s2 === 302, [$s1, $s, $s2]);
[$s] = http('GET', "$H$admin/logout", null, [], $jar);
[$s2] = $browser('GET', "$admin/records?list=$shops");
check('F-3/4', 'ログアウトは GET ではできない(リンクや画像で勝手にログアウトさせられない)', $s2 === 200, [$s, $s2]);
// パスワードを変えたとき、ほかの場所のセッション
[$s1] = $login($j2, $user, $pass);
$newPass = bin2hex(random_bytes(10));
[$s] = $post("$admin/profile", ['display_name' => 'Harness', 'current' => 'wrong-password', 'password' => $newPass, 'confirm' => $newPass]);
[$sx] = $login("$tmp/cookies-f3.txt", $user, $newPass);
check('F-3/5', '今のパスワードが違えばパスワードは変えられない', $s === 200 && $sx !== 303, [$s, $sx]);
foreach (glob("$tmp/data/auth/*.json") ?: [] as $f) {
    unlink($f);
}
[$s] = $post("$admin/profile", ['display_name' => 'Harness', 'current' => $pass, 'password' => $newPass, 'confirm' => $newPass]);
[$s3] = http('GET', "$H$admin/records?list=$shops", null, [], $j2);
[$s4] = $browser('GET', "$admin/records?list=$shops");
check('F-3/6', 'パスワードを変えた本人のセッションは続く', $s === 303 && $s4 === 200, [$s, $s4]);
check('F-3/7', 'パスワードを変えたら、ほかの場所のセッションは使えなくなる(盗まれたセッションを切る)', $s1 === 303 && $s3 === 302, [$s1, $s3]);
$pass = $newPass;
// ---- F-4 ユーザーの列挙
foreach (glob("$tmp/data/auth/*.json") ?: [] as $f) {
    unlink($f);
}
$t = [];
$msg = [];
foreach (['nosuchuser_zz' => 'x-wrong-1', $user => 'x-wrong-2'] as $lg => $pw) {
    $t0 = microtime(true);
    [$s, , $b] = $login("$tmp/cookies-f4.txt", $lg, $pw);
    $t[] = microtime(true) - $t0;
    $msg[] = preg_match('/<div[^>]*notice-error[^>]*>(.*?)<\/div>/s', $b, $mm) ? trim(strip_tags($mm[1])) : substr(strip_tags($b), 0, 80);
}
check('F-4/1', '無いユーザーと、パスワード違いで同じ文が出る(ユーザー名を当てられない)', $msg[0] === $msg[1] && $msg[0] !== '', $msg);
check('F-4/2', '無いユーザーでもパスワードの照合の時間がかかる(時間の差で当てられない。差 0.15 秒未満)', abs($t[0] - $t[1]) < 0.15, array_map(static fn($x) => round($x, 3), $t));
// ---- F-5 MCP の鍵とルール
$post("$admin/ai-access", ['do' => 'rules', 'enabled' => '1', 'categories' => '1']); // 公開・ゴミ箱・構造・画像は許さない
[$r, $err] = $tool('trash_records', ['ids' => [$alpha]]);
check('F-5/1', 'ルールで許していない道具(trash_records)は呼んでも動かない', $err && (string)$pdo->query("SELECT status FROM records WHERE id = $alpha")->fetchColumn() === 'publish', [$r, $err]);
[$r, $err] = $tool('create_node', ['kind' => 'dir', 'slug' => 'mcpevil', 'title' => 'x']);
check('F-5/2', 'ルールで許していない道具(create_node)は呼んでも動かない', $err && (int)$pdo->query("SELECT COUNT(*) FROM records WHERE slug = 'mcpevil'")->fetchColumn() === 0, [$r, $err]);
[$r] = $tool('save_record', ['id' => $alpha, 'title' => 'MCP CHANGED']);
[, , $b] = $pub('/ramen/alpha');
check('F-5/3', '公開を許さないとき、公開中の内容は変わらない(下書きの版になる)', !str_contains($b, 'MCP CHANGED'), $r);
$post("$admin/ai-access", ['do' => 'rules', 'categories' => '1']); // AI の入口を止める
[$r, $err] = $tool('get_site_structure');
check('F-5/4', '「AI の入口を許す」を切ると、正しい鍵でも何もできない', $err || $r === null, [$r, $err]);
$post("$admin/ai-access", ['do' => 'rules', 'enabled' => '1']);
$kid = (int)$pdo->query("SELECT id FROM api_keys WHERE name = 'security harness'")->fetchColumn();
$post("$admin/ai-access", ['do' => 'revoke', 'id' => (string)$kid]);
[$s] = http('POST', "$H$admin/mcp", json_encode(['jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list']), ['Content-Type: application/json', 'Accept: application/json, text/event-stream', "Authorization: Bearer $key"]);
check('F-5/5', '取り消した鍵は 401', $s === 401, $s);
[$s] = http('POST', "$H$admin/mcp", json_encode(['jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list']), ['Content-Type: application/json', 'Accept: application/json, text/event-stream', 'Authorization: Bearer ' . substr($key, 0, -4) . '0000']);
check('F-5/6', '鍵の最後の数文字だけ違うものは 401', $s === 401, $s);
[$s, , $b] = http('GET', "$H$admin/mcp/c/" . str_repeat('0', 32));
[$s2, , $b2] = http('GET', "$H$admin/mcp/c/" . str_repeat('0', 31) . 'x');
check('F-5/7', '無いコネクターの入口は、ふつうの無いページと同じ扱い(入口があることを見せない)', $s === $s2 && $s === 404 && $b === $b2, [$s, $s2]);
// ---- F-6 SSRF(サーバーから外への通信)
require_once "$site/nodephp/nodephp.php";
$ssrfDir = "$tmp/ssrf";
@mkdir($ssrfDir);
$runFetch = static function (array $allow, string $url) use ($ssrfDir): string {
    file_put_contents("$ssrfDir/f.ts", 'export async function go(u: string) { try { const r = await fetch(u); return "ok:" + r.status } catch (e) { return "err:" + String((e as Error).message) } }');
    $e = new NodePHP\Engine($ssrfDir);
    if ($allow) {
        $e->allowFetch($allow, ['timeout' => 3000]);
    }
    $ex = $e->run("$ssrfDir/f.ts");
    return (string)$e->call($ex['go'], [$url]);
};
$r = $runFetch([], "$H/");
check('F-6/1', 'sitepress の入口は fetch を許していない(index.php に allowFetch が無い)', !str_contains((string)file_get_contents("$site/index.php"), 'allowFetch') && str_starts_with($r, 'err:') && str_contains($r, 'not allowed'), $r);
$bad = [];
foreach (["http://127.0.0.1:$port/", "http://localhost:$port/", 'http://169.254.169.254/latest/meta-data/', 'http://10.0.0.1/', 'http://192.168.0.1/', 'http://172.16.0.1/',
    'http://0.0.0.0/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:a9fe:a9fe]/', 'http://2130706433/', 'http://0x7f000001/', 'http://127.1/', 'http://017700000001/',
    'http://[fd00::1]/', 'http://[fe80::1]/', 'http://100.64.0.1/', "http://user:pw@127.0.0.1:$port/", 'file:///etc/passwd', 'gopher://127.0.0.1:25/', 'http://169.254.169.254.nip.io/'] as $u) {
    $r = $runFetch(['*'], $u);
    // 接続の失敗ではなく、検査で断ったこと(内部のアドレス・URL が不正・名前が引けない)を見る
    if (!preg_match('/^err:fetch: (.*(internal address|invalid URL|cannot resolve|not an http))/', $r)) {
        $bad[] = [$u, $r];
    }
}
check('F-6/2', 'どこでも許した(*)ときも、社内・ループバック・メタデータ(169.254.169.254)・IPv6 の内部・変わった書き方の IP には届かない', $bad === [], $bad);
// 許可した相手からの転送で内部へ行かせない
$redir = "$tmp/redir";
@mkdir($redir);
file_put_contents("$redir/r.php", '<?php header("Location: " . ($_GET["to"] ?? "/"), true, 302);');
$rp = $port + 1;
while (@fsockopen('127.0.0.1', $rp)) {
    $rp++;
}
$rproc = proc_open(['php', '-S', "127.0.0.1:$rp", "$redir/r.php"], [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'a'], 2 => ['file', '/dev/null', 'a']], $pp);
for ($i = 0; $i < 30 && !@fsockopen('127.0.0.1', $rp); $i++) {
    usleep(100000);
}
$r1 = $runFetch(["http://127.0.0.1:$rp"], "http://127.0.0.1:$rp/?to=" . rawurlencode('http://169.254.169.254/latest/meta-data/'));
$r2 = $runFetch(["http://127.0.0.1:$rp"], "http://127.0.0.1:$rp/?to=" . rawurlencode("http://127.0.0.1:$port/"));
proc_terminate($rproc);
proc_close($rproc);
check('F-6/3', '許可した相手が内部のアドレス・許可していない相手へ転送しても、たどらない', str_contains($r1, 'not allowed') && str_contains($r2, 'not allowed'), [$r1, $r2]);
// ---- F-7 Apache: アップロード先・データの置き場
$bad = [];
foreach (['/assets/uploads/.htaccess', '/assets/uploads/x.php', '/assets/uploads/2026/', '/sitepress/.git/config', '/sitepress/nodephp/nodephp.php', '/sitepress/tests/security/harness.php', '/sitepress/seed/site.ts', '/sitepress/.htaccess', '/data/sitepress.sqlite', '/../data/sitepress.sqlite'] as $u) {
    [$s, , $b] = http('GET', 'http://127.0.0.1' . $u);
    if (!in_array($s, [403, 404], true) || str_contains($b, '<?php') || str_contains($b, 'SQLite format')) {
        $bad[] = [$u, $s];
    }
}
check('F-7', 'Apache: アップロード先の .htaccess・PHP、.git、ソース、DB は開けない', $bad === [], $bad);
[, $h] = http('GET', 'http://127.0.0.1/');
echo (isset($h['strict-transport-security']) ? 'info  ' : 'INFO  ') . '[F-8] Strict-Transport-Security(HSTS): ' . ($h['strict-transport-security'] ?? '未設定(手元は HTTP。本番の HTTPS で出すか要確認。NG には数えない)') . "\n";
// ---- F-9 総当たりの制限(5 回で止まる。正しいパスワードでも入れない)
foreach (glob("$tmp/data/auth/*.json") ?: [] as $f) {
    unlink($f);
}
$codes = [];
for ($i = 0; $i < 5; $i++) {
    [$codes[]] = $login("$tmp/cookies-f9.txt", $user, "wrong-$i");
}
[$s, , $b] = $login("$tmp/cookies-f9.txt", $user, $pass);
check('F-9/1', 'ログインの失敗 5 回で止まり、6 回目は正しいパスワードでも入れない', $s === 200 && str_contains($b, 'Too many failed attempts'), [$codes, $s]);
// ---- F-10 既定のユーザー(admin / admin)。ユーザーが 0 人でも、検証用の設定でなければ作らない
foreach (glob("$tmp/data/auth/*.json") ?: [] as $f) {
    unlink($f);
}
$pdo->exec('DELETE FROM users');
[$s, , $b] = $login("$tmp/cookies-f10.txt", 'admin', 'admin');
$n = (int)$pdo->query('SELECT COUNT(*) FROM users')->fetchColumn();
check('F-10/1', '本番の設定(SITEPRESS_DEBUG なし)では、ユーザーが 0 人でも admin / admin を作らず、入れない', $s !== 303 && $n === 0, [$s, $n]);
$vh = @file_get_contents('/etc/httpd/conf.d/vhost.conf');
echo 'INFO  [F-10/2] 手元の Apache の SITEPRESS_DEBUG: ' . (is_string($vh) ? (preg_match('/SetEnv\s+SITEPRESS_DEBUG\s+(\S+)/', $vh, $mm) ? $mm[1] . '(検証用。本番の vhost には書かないこと)' : 'なし') : '読めない') . "\n";

// G-4 詳細ページの項目 source を消しても、サイト内検索が落ちない(ZAP の検査で項目を消され、/search が 500 になった)。最後に行う(項目を消すので)
$pdo->exec("DELETE FROM fields WHERE key = 'source'");
foreach (['/search?q=a', '/search?q=%2B', '/search?q=%3C', '/search?q=%00'] as $i => $u) {
    [$s] = $pub($u);
    check("G-4/$i", "項目 source が無い状態で $u → 500 にしない", $s === 200, $s);
}

echo "\n{$passed} passed, {$fails} failed\n";
if ($ngList) {
    echo "\nNG:\n" . implode("\n", $ngList) . "\n";
}
echo "server log: {$log}\n";
exit($fails === 0 ? 0 : 1);
