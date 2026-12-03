<?php
/**
 * AI(MCP)の入口のテストのハーネス。php tests/mcp/harness.php [--claude] [--db=PATH] [--dir=PATH]
 *
 * サイト一式と DB の写しを作業用のディレクトリ(既定は <サイト>/work/mcp-harness。リポジトリの外なのでコミットに入らない)に置き、
 * PHP の組み込みサーバーで別に立てて、HTTP で通しで確かめる。Apache の環境・本物の DB・アップロード先・試行回数の記録には触れない。
 * 作業用のディレクトリは実行のたびに作り直し、終わっても残す(サーバーのログ・DB・アップロードを後から見られる。TK 指示)。
 *
 *   - API キーの入口(<管理画面>/mcp): 鍵・ルール・道具・下書き・サニタイズ・画像・Origin
 *   - claude.ai のコネクター用の一時的な入口(<管理画面>/mcp/c/<32 桁>): OAuth の情報・authorize・同意・トークン・期限・閉じる
 *   - 入口ごとの MCP の接続(Mcp-Session-Id)
 *   - --claude: 本物の Claude Code(claude -p。一時的な MCP の設定だけを使い、利用者の設定は変えない)から鍵の入口に繋ぎ、読み書きする
 *
 * DB は既定で空から作る(インストーラーで表と articles・pages を作り、テスト用のデータは MCP の道具で作る。サイトの投稿データ seed/ は写さない
 * = 公開リポジトリと同じ状態)。--db=PATH なら、その DB の写しを使う(手元のサイトでのドッグフーディング。ramen/shops がある前提)。
 * ログインはテスト用のユーザー(本物のユーザーのパスワードは使わない)。
 */
declare(strict_types=1);

$opts = getopt('', ['claude', 'db:', 'dir:']);
$site = dirname(__DIR__, 2);                       // public_html/sitepress
$dbSrc = $opts['db'] ?? null;
$config = require $site . '/config.php';
$admin = '/' . $config['admin_path'];

// ---- 作業用のディレクトリ(<tmp>/public_html/sitepress・<tmp>/data。相対パスの決まりは本物と同じ)
$tmp = rtrim($opts['dir'] ?? dirname($site, 2) . '/work/mcp-harness', '/');
if (str_starts_with(realpath(dirname($tmp)) ?: '', $site)) {
    fwrite(STDERR, "--dir must be outside the sitepress repository\n");
    exit(2);
}
if (is_dir($tmp)) {
    // 前回の分。このハーネスが作ったもの(目印のファイルがある)だけを消す
    if (!is_file("$tmp/.mcp-harness") && count(scandir($tmp)) > 2) {
        fwrite(STDERR, "$tmp exists and was not made by this harness\n");
        exit(2);
    }
    exec('rm -rf ' . escapeshellarg($tmp));
}
@mkdir($tmp, 0777, true);
file_put_contents("$tmp/.mcp-harness", "made by public_html/sitepress/tests/mcp/harness.php\n");
$copy = static function (string $from, string $to) use (&$copy, $dbSrc, $site): void {
    @mkdir($to, 0777, true);
    foreach (new DirectoryIterator($from) as $f) {
        if ($f->isDot() || $f->getFilename() === '.git' || ($dbSrc === null && $f->getPathname() === "$site/seed")) {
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
if ($dbSrc === null) {
    // 空から: インストーラー(管理画面のパスは変えない)
    exec(implode(' ', array_map('escapeshellarg', ['php', "$tmp/public_html/sitepress/bin/install.php", "--user=$user", "--password=$pass", '--keep-admin-path'])) . ' 2>&1', $out, $code);
    if ($code !== 0) {
        fwrite(STDERR, "install failed:\n" . implode("\n", $out) . "\n");
        exit(2);
    }
} else {
    if (!is_file($dbSrc) || !copy($dbSrc, "$tmp/data/sitepress.sqlite")) {
        fwrite(STDERR, "DB not found: $dbSrc\n");
        exit(2);
    }
    // テスト用のユーザー(写しの DB だけ)
    $pdo = new PDO("sqlite:$tmp/data/sitepress.sqlite");
    $pdo->prepare('DELETE FROM users WHERE login = ?')->execute([$user]);
    $pdo->prepare('INSERT INTO users (login, password_hash, display_name, created_at) VALUES (?, ?, ?, ?)')
        ->execute([$user, password_hash($pass, PASSWORD_DEFAULT), 'Harness', date('Y-m-d H:i:s')]);
}
$pdo = new PDO("sqlite:$tmp/data/sitepress.sqlite");

// ---- サーバー
$port = 0;
for ($p = 18700; $p < 18800 && $port === 0; $p++) {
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
$cleanup = static function () use (&$proc): void {
    if (is_resource($proc)) {
        proc_terminate($proc);
        proc_close($proc);
    }
};
register_shutdown_function($cleanup);
for ($i = 0; $i < 50 && !@fsockopen('127.0.0.1', $port); $i++) {
    usleep(100000);
}

// ---- HTTP
$jar = "$tmp/cookies.txt";
/** @return array{0:int,1:array<string,string>,2:string} 状態・ヘッダー(小文字)・本文。転送は追わない */
function http(string $method, string $url, ?string $body = null, array $headers = [], ?string $jar = null): array
{
    $h = [];
    $c = curl_init($url);
    curl_setopt_array($c, [
        CURLOPT_CUSTOMREQUEST => $method, CURLOPT_RETURNTRANSFER => true, CURLOPT_FOLLOWLOCATION => false, CURLOPT_TIMEOUT => 60,
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_HEADERFUNCTION => static function ($c, string $line) use (&$h): int {
            if (str_contains($line, ':')) {
                [$k, $v] = explode(':', $line, 2);
                $h[strtolower(trim($k))] = trim($v);
            }
            return strlen($line);
        },
    ]);
    if ($method === 'HEAD') {
        curl_setopt($c, CURLOPT_NOBODY, true);
    }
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
function check(string $name, bool $ok, mixed $detail = ''): void
{
    global $fails, $passed;
    $ok ? $passed++ : $fails++;
    echo ($ok ? 'ok    ' : 'NG    ') . $name . ($ok ? '' : ' :: ' . substr(is_string($detail) ? $detail : json_encode($detail, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 0, 400)) . "\n";
}
$csrf = static fn(string $b): string => preg_match('/name="_csrf" value="([0-9a-f]+)"/', $b, $m) ? $m[1] : '';
$form = static fn(array $d): string => http_build_query($d);
// 管理画面(ブラウザの代わり。Cookie を持つ)
$browser = static fn(string $method, string $path, ?array $data = null): array =>
    http($method, $H . $path, $data === null ? null : $form($data), $data === null ? [] : ['Content-Type: application/x-www-form-urlencoded'], $jar);

echo "server: {$H} (copy: {$tmp}。終わっても残す)\n";
[, , $b] = $browser('GET', "$admin/login");
[$s, $h] = $browser('POST', "$admin/login", ['_csrf' => $csrf($b), 'log' => $user, 'pwd' => $pass]);
check('ログイン(テスト用のユーザー)', $s === 303, [$s, $h['location'] ?? '']);
$setRules = static function (array $on) use ($browser, $admin, $csrf): void {
    [, , $b] = $browser('GET', "$admin/ai-access");
    $d = ['_csrf' => $csrf($b), 'do' => 'rules'];
    foreach ($on as $k) {
        $d[$k] = '1';
    }
    $browser('POST', "$admin/ai-access", $d);
};

// ================================================================ API キーの入口
echo "-- API キーの入口\n";
[$s, , $b] = $browser('GET', "$admin/ai-access");
check('AI Access の画面', $s === 200 && str_contains($b, 'Endpoint'), $s);
[$s, , $b] = $browser('POST', "$admin/ai-access", ['_csrf' => $csrf($b), 'do' => 'create', 'name' => 'harness key']);
$key = preg_match('/value="(sp_[0-9a-f]{12}_[0-9a-f]{48})"/', $b, $m) ? $m[1] : '';
check('鍵は作った画面に一度だけ出る', $key !== '', substr($b, -300));
[, , $b] = $browser('GET', "$admin/ai-access");
check('鍵は二度と出ない', $key !== '' && !str_contains($b, $key) && str_contains($b, 'harness key'));
 
$J = ['Content-Type: application/json', 'Accept: application/json, text/event-stream'];
$rpc = static function (?array $msg, ?string $k, array $extra = [], string $method = 'POST', ?string $raw = null) use ($H, $admin, $J): array {
    [$s, $h, $b] = http($method, "$H$admin/mcp", $method === 'POST' ? ($raw ?? json_encode($msg)) : null,
        array_merge($J, $k !== null ? ["Authorization: Bearer $k"] : [], $extra));
    return [$s, $b === '' ? null : json_decode($b, true), $h];
};
$n = 0;
$call = static function (string $method, array $params = []) use (&$n, $rpc, &$key): array {
    return $rpc(['jsonrpc' => '2.0', 'id' => ++$n, 'method' => $method, 'params' => (object)$params], $key);
};
$tool = static function (string $name, array $args = []) use ($call): array {
    [, $r] = $call('tools/call', ['name' => $name, 'arguments' => (object)$args]);
    $res = $r['result'] ?? [];
    return [json_decode($res['content'][0]['text'] ?? 'null', true), $res['isError'] ?? false];
};
// ---- テスト用のデータ(空から始めたとき)。MCP の道具だけで作る: ramen/shops(架空の店)と、記事の項目・カテゴリー・詳細ページの記事
if ($dbSrc === null) {
    echo "-- テスト用のデータを MCP で作る\n";
    $setRules(['enabled', 'publish', 'categories', 'uploads', 'structure']);
    $ok = static fn(array $r): bool => ($r[0]['ok'] ?? false) === true && !$r[1];
    $fx = [];
    $fx[] = $ok($tool('create_node', ['kind' => 'dir', 'slug' => 'ramen', 'title' => 'Ramen']));
    $fx[] = $ok($tool('create_node', ['parent' => 'ramen', 'kind' => 'list', 'slug' => 'shops', 'title' => 'Ramen Shops']));
    $opt = static fn(array $vs): array => array_map(static fn($v) => ['value' => $v, 'label' => ucfirst($v)], $vs);
    $fx[] = $ok($tool('save_field', ['list' => 'ramen/shops', 'key' => 'area', 'label' => 'Area', 'input' => 'select', 'options' => $opt(['station', 'downtown', 'north']), 'searchable' => true]));
    $fx[] = $ok($tool('save_field', ['list' => 'ramen/shops', 'key' => 'soup', 'label' => 'Soup', 'input' => 'select', 'options' => $opt(['shoyu', 'miso', 'shio']), 'searchable' => true]));
    foreach ([['Alpha Shoyu', 'alpha', 'station', 'shoyu'], ['Beta Miso', 'beta', 'downtown', 'miso'], ['Gamma Shio', 'gamma', 'north', 'shio']] as [$t, $sl, $ar, $so]) {
        $fx[] = $ok($tool('save_record', ['list' => 'ramen/shops', 'title' => $t, 'slug' => $sl, 'status' => 'publish', 'body_html' => "<p>$t is a test shop.</p>", 'fields' => ['area' => $ar, 'soup' => $so]]));
    }
    $fx[] = $ok($tool('save_field', ['list' => 'articles/articles', 'key' => 'source', 'label' => 'Data Source', 'input' => 'text']));
    $fx[] = $ok($tool('save_field', ['list' => 'articles/articles', 'key' => 'view', 'label' => 'Page Type', 'input' => 'select', 'options' => [['value' => 'detail', 'label' => 'Detail page'], ['value' => 'search', 'label' => 'Search page']]]));
    $fx[] = $ok($tool('save_category', ['list' => 'articles/articles', 'name' => 'Ramen', 'slug' => 'ramen']));
    $fx[] = $ok($tool('save_record', ['list' => 'articles/articles', 'title' => 'Ramen Shop', 'slug' => 'shop', 'status' => 'publish', 'categories' => ['ramen'],
        'body_html' => '<h2>{{title}}</h2>{{body}}', 'fields' => ['source' => 'ramen/shops', 'view' => 'detail']]));
    $fx[] = $ok($tool('save_record', ['list' => 'articles/articles', 'title' => 'Ramen in Town', 'slug' => 'ramen', 'status' => 'publish', 'categories' => ['ramen'], 'body_html' => '<p>Our ramen picks.</p>']));
    check('テスト用のデータ(リスト・項目・店 3 軒・カテゴリー・詳細ページの記事)', !in_array(false, $fx, true), $fx);
    [$s, , $b] = http('GET', "$H/ramen/alpha");
    check('詳細ページが公開側で開ける(/ramen/alpha)', $s === 200 && str_contains($b, 'Alpha Shoyu'), $s);
    [$s, , $b] = $browser('GET', "$admin/");
    check('ダッシュボード(サイトの投稿データが無くても開く)', $s === 200 && str_contains($b, 'At a Glance'), $s);
}
$setRules(['enabled', 'categories', 'uploads']);

$init = ['jsonrpc' => '2.0', 'id' => 1, 'method' => 'initialize', 'params' => ['protocolVersion' => '2025-06-18', 'capabilities' => (object)[], 'clientInfo' => ['name' => 'harness', 'version' => '1']]];
[$s] = $rpc($init, null);
check('鍵なし 401', $s === 401, $s);
[$s] = $rpc($init, 'sp_000000000000_' . str_repeat('0', 48));
check('違う鍵 401', $s === 401, $s);
[$s] = $rpc(null, $key, [], 'GET');
check('GET 405', $s === 405, $s);
[$s, $r] = $rpc($init, $key);
check('initialize', $s === 200 && ($r['result']['protocolVersion'] ?? '') === '2025-06-18' && ($r['result']['serverInfo']['name'] ?? '') === 'sitepress', $r);
[$s, $r] = $rpc(['jsonrpc' => '2.0', 'method' => 'notifications/initialized'], $key);
check('通知だけなら 202', $s === 202 && $r === null, $s);
[$s, $r] = $rpc(null, $key, [], 'POST', '{bad');
check('壊れた JSON は -32700', $s === 400 && ($r['error']['code'] ?? 0) === -32700, $r);
[$s] = $rpc(['jsonrpc' => '2.0', 'id' => 5, 'method' => 'tools/list'], $key, ['Origin: https://evil.example']);
check('別のサイトの Origin は 403', $s === 403, $s);
[, $r] = $call('tools/list');
$names = array_column($r['result']['tools'] ?? [], 'name');
check('ルールで許していない道具は出ない', !in_array('trash_records', $names, true) && !in_array('create_node', $names, true) && in_array('save_record', $names, true) && in_array('upload_image', $names, true), $names);
[$st] = $tool('get_site_structure');
check('get_site_structure', in_array('ramen', array_column($st['virtual_databases'] ?? [], 'path'), true) && ($st['rules']['publish'] ?? null) === false);
[$L] = $tool('get_list', ['list' => 'ramen/shops']);
check('get_list(項目)', in_array('area', array_column($L['fields'] ?? [], 'key'), true), $L['fields'] ?? $L);
[$f] = $tool('find_records', ['list' => 'ramen/shops', 'limit' => 1]);
$rid = $f['items'][0]['id'] ?? 0;
check('find_records', isset($f['total']) && $rid > 0, $f);
[$g] = $tool('get_record', ['id' => $rid]);
check('get_record', ($g['id'] ?? 0) === $rid && isset($g['body_html']), $g);
// 公開側の URL(サイトマップと同じ決まり。読み込み元のリストの店は /<記事のカテゴリー>/<slug>)を実際に開ける
$pub = static fn(?string $u): array => $u === null ? [0] : http('GET', $H . substr($u, strlen($config['site_url'])));
check('公開中の店の URL が開ける', is_string($g['url'] ?? null) && str_ends_with($g['url'], '/' . $g['slug']) && $pub($g['url'])[0] === 200, $g['url'] ?? null);
[$fa] = $tool('find_records', ['list' => 'articles/articles', 'status' => 'publish', 'limit' => 50]);
$bad = [];
foreach ($fa['items'] ?? [] as $it) {
    if ($it['url'] !== null && $pub($it['url'])[0] !== 200) {
        $bad[] = $it['url'];
    }
}
check('公開中の記事の URL はすべて開ける(ページの無いものは null)', ($fa['items'] ?? []) !== [] && $bad === [], $bad);
[$sv] = $tool('save_record', ['list' => 'articles/articles', 'title' => 'Harness test', 'body_html' => '<p>hi<script>x</script></p>', 'status' => 'publish']);
check('公開を許さないとき、新規は下書き', ($sv['ok'] ?? false) && $sv['status'] === 'draft' && str_contains($sv['outcome'] ?? '', 'not allowed'), $sv);
$nid = $sv['id'] ?? 0;
[$g] = $tool('get_record', ['id' => $nid]);
check('本文はサニタイズされる', !str_contains($g['body_html'] ?? '<script>', '<script>') && str_contains($g['body_html'] ?? '', 'hi'), $g['body_html'] ?? '');
[$sv] = $tool('save_record', ['id' => $rid, 'title' => 'Changed by AI']);
check('公開中への変更は下書きの版', ($sv['ok'] ?? false) && $sv['status'] === 'publish' && str_contains($sv['outcome'] ?? '', 'draft revision'), $sv);
[$g] = $tool('get_record', ['id' => $rid]);
check('公開中の題は変わらず、下書きの版に変更がある', ($g['title'] ?? '') !== 'Changed by AI' && ($g['pending_draft']['title'] ?? '') === 'Changed by AI', $g['pending_draft'] ?? null);
$tool('save_record', ['id' => $rid, 'body_html' => '<p>new body</p>']);
[$g] = $tool('get_record', ['id' => $rid]);
check('続けての変更は下書きの版を元にする', ($g['pending_draft']['title'] ?? '') === 'Changed by AI' && str_contains($g['pending_draft']['body_html'] ?? '', 'new body'), $g['pending_draft'] ?? null);
[$sv, $err] = $tool('save_record', ['list' => 'ramen/shops', 'title' => 'x', 'fields' => ['area' => 'nowhere']]);
check('入力の誤り', $err && ($sv['ok'] ?? true) === false && isset($sv['errors']['fields.area']), $sv);
[$sv, $err] = $tool('trash_records', ['ids' => [$nid]]);
check('ゴミ箱はルールで拒む', $err && str_contains($sv['error'] ?? '', 'not allowed'), $sv);
$chunk = static fn(string $t, string $d): string => pack('N', strlen($d)) . $t . $d . pack('N', crc32($t . $d));
$png = "\x89PNG\r\n\x1a\n" . $chunk('IHDR', pack('NNCCCCC', 1, 1, 8, 2, 0, 0, 0)) . $chunk('tEXt', "Comment\0secret") . $chunk('IDAT', gzcompress("\x00\xff\x00\x00")) . $chunk('IEND', '');
[$up] = $tool('upload_image', ['data_base64' => base64_encode($png)]);
check('画像のアップロード', ($up['ok'] ?? false) && str_starts_with($up['url'] ?? '', '/assets/uploads/'), $up);
check('アップロード先は写しの中', isset($up['url']) && is_file("$tmp/public_html" . $up['url']) && !str_contains((string)file_get_contents("$tmp/public_html" . $up['url']), 'secret'));
[$up2, $err] = $tool('upload_image', ['data_base64' => base64_encode('<?php echo 1;')]);
check('PHP は画像として受けない', $err && ($up2['ok'] ?? true) === false, $up2);
$setRules(['enabled', 'publish', 'trash', 'categories', 'uploads']);
[$sv] = $tool('save_record', ['id' => $nid, 'status' => 'publish']);
check('公開を許せば公開できる', ($sv['status'] ?? '') === 'publish', $sv);
[$sv] = $tool('trash_records', ['ids' => [$nid]]);
check('ゴミ箱を許せば移せる', ($sv['moved'] ?? 0) === 1, $sv);
$setRules([]);
[$s] = $call('tools/list');
check('入口を切ると 403', $s === 403, $s);
$setRules(['enabled', 'categories', 'uploads']);

// ================================================================ claude.ai のコネクター用の一時的な入口
echo "-- 一時的な入口(OAuth)と、入口ごとの MCP の接続\n";
$issue = static function (string $name) use ($browser, $admin, $csrf): array {
    [, , $b] = $browser('GET', "$admin/ai-access");
    [, , $b] = $browser('POST', "$admin/ai-access", ['_csrf' => $csrf($b), 'do' => 'issue', 'connector_name' => $name]);
    preg_match_all('/value="([^"]+)" readonly aria-label="(Server URL|OAuth Client ID|OAuth Client Secret)"/', $b, $m, PREG_SET_ORDER);
    $v = [];
    foreach ($m as $x) {
        $v[$x[2]] = html_entity_decode($x[1]);
    }
    return [$v, $b];
};
[$v] = $issue('harness conn');
check('発行(URL・client ID・secret)', count($v) === 3, $v);
$url = $v['Server URL'] ?? '';
$cid = $v['OAuth Client ID'] ?? '';
$sec = $v['OAuth Client Secret'] ?? '';
$path = (string)parse_url($url, PHP_URL_PATH);
$pid = substr($path, -32);
check('URL は <管理画面>/mcp/c/<32 桁>', (bool)preg_match('#^' . preg_quote($admin, '#') . '/mcp/c/[0-9a-f]{32}$#', $path), $url);
$mcpUrl = $H . $path;
[$s, $h] = http('POST', $mcpUrl, json_encode($init), $J);
check('鍵なしは 401 と情報の場所', $s === 401 && str_contains($h['www-authenticate'] ?? '', 'resource_metadata="' . $config['site_url'] . '/.well-known/oauth-protected-resource' . $path . '"'), [$s, $h['www-authenticate'] ?? '']);
[$s, , $b] = http('GET', "$H/.well-known/oauth-protected-resource$path");
$prm = json_decode($b, true);
check('保護されたリソースの情報', $s === 200 && ($prm['resource'] ?? '') === $url && ($prm['authorization_servers'] ?? []) === [$url], [$s, $b]);
[$s] = http('GET', "$mcpUrl/.well-known/oauth-protected-resource");
check('同じ情報(入口の下)', $s === 200, $s);
$asm = [];
foreach (["$H/.well-known/oauth-authorization-server$path", "$H/.well-known/openid-configuration$path", "$mcpUrl/.well-known/openid-configuration", "$mcpUrl/.well-known/oauth-authorization-server"] as $u) {
    [$s, , $b] = http('GET', $u);
    $asm = json_decode($b, true) ?? [];
    check('認可サーバーの情報 ' . substr($u, strlen($H)), $s === 200 && ($asm['issuer'] ?? '') === $url, [$s, $b]);
}
check('登録の窓口は無い', !isset($asm['registration_endpoint']));
check('authorize と token は入口の下', ($asm['authorization_endpoint'] ?? '') === "$url/authorize" && ($asm['token_endpoint'] ?? '') === "$url/token", $asm);
// 無い・違う ID は、管理画面のほかの無いページと同じ応答
[$so, , $bo] = http('POST', "$H$admin/mcp/c/nosuchpage", json_encode($init), $J);
[$s, , $b] = http('POST', "$H$admin/mcp/c/" . str_repeat('0', 32), json_encode($init), $J);
check('無い ID は、ほかの無いページと同じ応答', $s === $so && $b === $bo, [$s, $so]);
[$s, , $b] = http('GET', "$H/.well-known/oauth-protected-resource$admin/mcp/c/" . str_repeat('0', 32));
check('無い ID の情報は 404', $s === 404, $s);
[$s, $h] = http('GET', $mcpUrl);
check('入口に GET は 405', $s === 405 && str_contains($h['allow'] ?? '', 'POST'), $s);
[$s] = http('POST', "$H/.well-known/oauth-protected-resource$path", 'x');
check('情報に POST は 405', $s === 405, $s);
[$s, , $b] = http('POST', "$mcpUrl/token", '', ['Content-Type: application/x-www-form-urlencoded']);
check('grant_type が無ければ 400', $s === 400 && str_contains($b, 'unsupported_grant_type'), [$s, $b]);
// PKCE
$b64u = static fn(string $x): string => rtrim(strtr(base64_encode($x), '+/', '-_'), '=');
$ver = $b64u(random_bytes(40));
$chal = $b64u(hash('sha256', $ver, true));
$CB = 'https://claude.ai/api/mcp/auth_callback';
$q = ['response_type' => 'code', 'client_id' => $cid, 'redirect_uri' => $CB, 'state' => 'st123', 'code_challenge' => $chal, 'code_challenge_method' => 'S256', 'resource' => $url];
[$s, $h, $b] = http('GET', "$mcpUrl/authorize?" . $form(array_merge($q, ['client_id' => 'spc_' . str_repeat('1', 24)])));
check('authorize: 違う client ID は 400(管理画面のパスを出さない)', $s === 400 && !isset($h['location']) && !str_contains($b, $admin . '/connect'), [$s, $b]);
[$s, $h] = http('GET', "$mcpUrl/authorize?" . $form(array_merge($q, ['redirect_uri' => 'https://evil.example/cb'])));
check('authorize: claude.ai 以外の戻り先は 400', $s === 400 && !isset($h['location']), $s);
[$s, $h] = http('GET', "$mcpUrl/authorize?" . $form($q));
$loc = $h['location'] ?? '';
parse_str((string)parse_url($loc, PHP_URL_QUERY), $lq);
check('authorize: 管理画面の同意の画面へ回す', $s === 302 && str_starts_with($loc, "$admin/connect?") && $lq == $q, [$s, $loc]);
[$s, $h] = http('GET', "$H$admin/connect?" . $form($q));
check('同意の画面はログインが要る', $s === 302 && str_contains($h['location'] ?? '', '/login?next='), [$s, $h['location'] ?? '']);
[$s, , $b] = $browser('GET', "$admin/connect?" . $form(array_merge($q, ['redirect_uri' => 'https://evil.example/cb'])));
check('同意: 違う戻り先は戻さずに断る', $s === 200 && str_contains(html_entity_decode($b, ENT_QUOTES), "not one of claude.ai"), $s);
[$s, $h] = $browser('GET', "$admin/connect?" . $form(array_merge($q, ['code_challenge_method' => 'plain'])));
check('同意: PKCE が S256 でなければ誤りを付けて戻す', $s === 302 && str_contains($h['location'] ?? '', 'error=invalid_request'), [$s, $h['location'] ?? '']);
[$s, , $b] = $browser('GET', "$admin/connect?" . $form($q));
check('同意の画面', $s === 200 && str_contains($b, 'Allow') && str_contains($b, 'claude.ai'), $s);
$t = $csrf($b);
[$s, $h] = $browser('POST', "$admin/connect", array_merge(['_csrf' => $t, 'do' => 'deny'], $q));
check('拒否は access_denied で戻す', $s === 302 && str_starts_with($h['location'] ?? '', "$CB?error=access_denied") && str_contains($h['location'], 'state=st123'), $h['location'] ?? '');
[$s, $h] = $browser('POST', "$admin/connect", array_merge(['_csrf' => $t, 'do' => 'allow'], $q));
$loc = $h['location'] ?? '';
parse_str((string)parse_url($loc, PHP_URL_QUERY), $lq);
check('許可は認可コードを付けて claude.ai に戻す', $s === 302 && str_starts_with($loc, "$CB?") && ($lq['state'] ?? '') === 'st123' && ($lq['iss'] ?? '') === $url && strlen($lq['code'] ?? '') === 64, $loc);
$tok = ['grant_type' => 'authorization_code', 'code' => $lq['code'] ?? '', 'redirect_uri' => $CB, 'code_verifier' => $ver, 'resource' => $url];
$FORM = ['Content-Type: application/x-www-form-urlencoded'];
[$s, , $b] = http('POST', "$mcpUrl/token", $form($tok + ['client_id' => $cid, 'client_secret' => 'sps_' . str_repeat('0', 48)]), $FORM);
check('違う secret は 401', $s === 401 && str_contains($b, 'invalid_client'), [$s, $b]);
[$s, $h, $b] = http('POST', "$mcpUrl/token", $form($tok), array_merge($FORM, ['Authorization: Basic ' . base64_encode("$cid:$sec")]));
$tr = json_decode($b, true) ?? [];
check('鍵を渡す(Basic 認証)', $s === 200 && ($tr['token_type'] ?? '') === 'Bearer' && ($tr['expires_in'] ?? 0) > 0 && $tr['expires_in'] <= 3600, [$s, $b]);
check('更新の鍵は出さない', !isset($tr['refresh_token']));
check('トークンの応答は no-store', str_contains($h['cache-control'] ?? '', 'no-store'));
$at = $tr['access_token'] ?? '';
[$s, , $b] = http('POST', "$mcpUrl/token", $form($tok + ['client_id' => $cid, 'client_secret' => $sec]), $FORM);
check('鍵は 1 回だけ(コードの再利用を拒む)', $s === 400 && str_contains($b, 'invalid_grant'), [$s, $b]);
[$s, , $b] = $browser('GET', "$admin/connect?" . $form($q));
check('鍵を渡したあとは同意できない', $s === 200 && str_contains($b, 'not valid'), $s);
$A = array_merge($J, ["Authorization: Bearer $at"]);
[$s, $h, $b] = http('POST', $mcpUrl, json_encode($init), $A);
$sid = $h['mcp-session-id'] ?? '';
check('initialize で MCP の接続ができる', $s === 200 && (json_decode($b, true)['result']['serverInfo']['name'] ?? '') === 'sitepress' && preg_match('/^[0-9a-f]{48}$/', $sid) === 1, [$s, $sid]);
$tc = json_encode(['jsonrpc' => '2.0', 'id' => 2, 'method' => 'tools/call', 'params' => ['name' => 'get_site_structure', 'arguments' => (object)[]]]);
[$s] = http('POST', $mcpUrl, $tc, $A);
check('接続 ID が無ければ 400', $s === 400, $s);
[$s] = http('POST', $mcpUrl, $tc, array_merge($A, ['Mcp-Session-Id: ' . str_repeat('a', 48)]));
check('無い接続 ID は 404', $s === 404, $s);
[$s] = http('POST', $mcpUrl, json_encode(['jsonrpc' => '2.0', 'method' => 'notifications/initialized']), array_merge($A, ["Mcp-Session-Id: $sid"]));
check('接続の中の通知は 202', $s === 202, $s);
[$s, , $b] = http('POST', $mcpUrl, $tc, array_merge($A, ["Mcp-Session-Id: $sid"]));
check('接続の中で道具を呼べる', $s === 200 && isset(json_decode($b, true)['result']), [$s, substr($b, 0, 200)]);
[, $h] = http('POST', $mcpUrl, json_encode($init), $A);
$sid2 = $h['mcp-session-id'] ?? '';
check('2 つ目の接続', $sid2 !== '' && $sid2 !== $sid);
[, , $b] = $browser('GET', "$admin/ai-access");
check('一覧に接続の数', (bool)preg_match('#Connected</td><td>2</td>#', $b));
[$s] = http('DELETE', $mcpUrl, null, ["Authorization: Bearer $at", "Mcp-Session-Id: $sid"]);
check('DELETE で接続を閉じる', $s === 204, $s);
[$s] = http('POST', $mcpUrl, $tc, array_merge($A, ["Mcp-Session-Id: $sid"]));
check('閉じた接続は 404', $s === 404, $s);
[$s] = http('POST', $mcpUrl, $tc, array_merge($A, ["Mcp-Session-Id: $sid2"]));
check('ほかの接続はそのまま', $s === 200, $s);
[$s, $h] = http('POST', $mcpUrl, json_encode($init), array_merge($J, ['Authorization: Bearer spo_' . str_repeat('0', 64)]));
check('違う鍵は 401', $s === 401 && str_contains($h['www-authenticate'] ?? '', 'invalid_token'), $s);
[$s] = $rpc($init, $at);
check('一時的な入口の鍵は通常の /mcp では通らない', $s === 401, $s);
// 2 つ目の入口: 1 つ目の接続 ID は通らない
[$v2] = $issue('second');
$path2 = (string)parse_url($v2['Server URL'] ?? '', PHP_URL_PATH);
check('入口ごとに違う URL', $path2 !== '' && $path2 !== $path);
// 期限切れ(写しの DB の時刻を戻す)
$pdo->prepare('UPDATE mcp_connectors SET expires_at = ? WHERE path_id = ?')->execute([time() - 1, $pid]);
[$s, , $b] = http('POST', $mcpUrl, $tc, array_merge($A, ["Mcp-Session-Id: $sid2"]));
check('期限切れは、ほかの無いページと同じ応答', $s === $so && $b === $bo, $s);
[$s] = http('GET', "$H/.well-known/oauth-protected-resource$path");
check('期限切れの情報は 404', $s === 404, $s);
[, , $b] = $browser('GET', "$admin/ai-access");
check('期限切れは一覧から消え、行も消える', !str_contains($b, 'harness conn') && (int)$pdo->query("SELECT COUNT(*) FROM mcp_connectors WHERE path_id = '$pid'")->fetchColumn() === 0);
check('接続も一緒に消える', (int)$pdo->query('SELECT COUNT(*) FROM mcp_sessions')->fetchColumn() === 0);
preg_match('/name="id" value="(\d+)"><button type="submit" name="do" value="close"/', $b, $m);
[$s] = $browser('POST', "$admin/ai-access", ['_csrf' => $csrf($b), 'do' => 'close', 'id' => $m[1] ?? '0']);
check('閉じる', $s === 303, $s);
[$s, , $b] = http('POST', $H . $path2, json_encode($init), $J);
check('閉じたあとは、ほかの無いページと同じ応答', $s === $so && $b === $bo, $s);

// ================================================================ 本物の Claude Code から
if (isset($opts['claude'])) {
    echo "-- 本物の Claude Code(claude -p)から鍵の入口へ\n";
    $nonce = 'Harness ' . bin2hex(random_bytes(4));
    $mcpConfig = "$tmp/mcp.json";
    file_put_contents($mcpConfig, json_encode(['mcpServers' => ['sitepress' => ['type' => 'http', 'url' => "$H$admin/mcp", 'headers' => ['Authorization' => "Bearer $key"]]]]));
    $prompt = "Use only the sitepress MCP tools. 1) Call get_site_structure. 2) Call save_record to create a new record in the list articles/articles "
        . "with title \"$nonce\" and body_html \"<p>Written by Claude Code through MCP.</p>\". "
        . "Then answer with exactly two lines: the paths of the virtual databases joined by commas, and the new record id.";
    $cmd = ['claude', '-p', $prompt, '--mcp-config', $mcpConfig, '--strict-mcp-config',
        '--allowedTools', 'mcp__sitepress__get_site_structure,mcp__sitepress__save_record', '--output-format', 'json'];
    $p = proc_open($cmd, [0 => ['file', '/dev/null', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pp, $tmp);
    $out = stream_get_contents($pp[1]);
    $errOut = stream_get_contents($pp[2]);
    $code = proc_close($p);
    $res = json_decode((string)$out, true);
    $text = (string)($res['result'] ?? '');
    echo "   claude: " . str_replace("\n", ' / ', trim($text)) . "\n";
    check('Claude Code が動いた', $code === 0 && is_array($res), [$code, substr((string)$errOut, 0, 300)]);
    check('Claude Code が構造を読めた', str_contains($text, 'ramen') && str_contains($text, 'articles'), $text);
    $row = $pdo->prepare('SELECT id, status FROM records WHERE title = ?');
    $row->execute([$nonce]);
    $rec = $row->fetch(PDO::FETCH_ASSOC);
    check('Claude Code が書いた記事が DB にある(下書き)', $rec !== false && $rec['status'] === 'draft', $rec);
    check('Claude Code の答えの id が合う', $rec !== false && str_contains($text, (string)$rec['id']), $text);
    $last = $pdo->query("SELECT last_used_at FROM api_keys WHERE name = 'harness key'")->fetchColumn();
    check('鍵の最終利用が残る', is_string($last) && $last !== '');
}

echo "\n{$passed} passed, {$fails} failed\n";
exit($fails === 0 ? 0 : 1);
