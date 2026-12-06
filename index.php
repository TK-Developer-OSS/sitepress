<?php
/**
 * sitepress の入口。すべてのリクエストをここで受け、pages/<パス>.ts を nodephp で実行する。
 *
 * ページ(.ts)の約束:
 *   export async function render()    … ページ全体を html`...`(nodephp:html)で返す。defer() の部分は後から流して出力し、
 *                                        region() の部分はブラウザ側で部分差し替えできる(NodePHP の Stream が出力する)
 *   export const template: string     … (旧い書き方)HTML。{{名前}} の位置に値を埋め込む(必ず HTML エスケープされる。
 *                                        html`...` で作った安全な HTML の値だけはそのまま出す)
 *   export function setup(): object   … 埋め込む値を返す。redirect() を呼ぶとそこで打ち切る
 *
 * POST はすべて、ページを実行する前にここで CSRF トークンを照合する(ページ側で忘れられないように)。
 */
declare(strict_types=1);

use LogicPHP\LogicChain\JsArray;
use LogicPHP\LogicChain\JsFunction;
use LogicPHP\LogicChain\JsObject;
use LogicPHP\LogicChain\JsThrow;
use LogicPHP\LogicChain\LimitError;
use LogicPHP\LogicChain\Rt;

require_once __DIR__ . '/nodephp/nodephp.php';
require_once __DIR__ . '/core/Session.php';
require_once __DIR__ . '/core/Js.php';
require_once __DIR__ . '/core/Sanitize.php';
require_once __DIR__ . '/core/Auth.php';
require_once __DIR__ . '/core/Uploads.php';
require_once __DIR__ . '/core/Module.php';

use NodePHP\Web\Html;
use NodePHP\Web\Stream;
use Sitepress\Auth;
use Sitepress\Module;
use Sitepress\NotFound;
use Sitepress\Redirect;
use Sitepress\Session;

(static function (): void {
    $debug = getenv('SITEPRESS_DEBUG') === '1';
    ini_set('display_errors', '0');
    date_default_timezone_set('Asia/Tokyo');
    error_reporting(E_ALL);

    header('X-Content-Type-Options: nosniff');
    header('X-Frame-Options: DENY');
    header('Referrer-Policy: strict-origin-when-cross-origin');
    // CSP: script は自分のサイトのものと、この応答の nonce の付いたもの(NodePHP の Stream が差し込む script)だけ。
    // style はインラインを許す(Tailwind の Play CDN が <style> を作り、テンプレートにも style 属性がある)。
    // form-action は付けない(claude.ai のコネクターの許可の画面は、送信のあと claude.ai へ転送する。Chrome は転送先も form-action で止める)
    $nonce = rtrim(strtr(base64_encode(random_bytes(18)), '+/', '-_'), '=');
    header("Content-Security-Policy: default-src 'self'; script-src 'self' 'nonce-{$nonce}'; style-src 'self' 'unsafe-inline'; "
        . "img-src 'self' data: https:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
    header_remove('X-Powered-By');

    // テストページへのリンク。検証用の設定のとき、全ページ(公開画面・管理画面・テストページ・エラーの画面)のフッターに入口が必ず差し込む
    $testLinks = $debug
        ? '<footer class="sitepress-test-links" style="margin:24px 0 0;padding:10px 16px;border-top:1px solid #8884;font:13px/1.6 system-ui,sans-serif">'
            . 'Test pages: <a href="/nodephp-demo">NodePHP Demo</a> · <a href="/nodephp-test">Conformance Tests</a></footer>'
        : '';

    $fail = static function (int $status, string $title, string $detail = '') use ($debug, $testLinks): never {
        if ($detail !== '') {
            error_log("sitepress: {$title}: {$detail}");
        }
        while (ob_get_level() > 0) {
            ob_end_clean();
        }
        http_response_code($status);
        header('Content-Type: text/html; charset=UTF-8');
        echo '<!doctype html><meta charset="utf-8"><title>', $status, '</title><h1>', htmlspecialchars($title), '</h1>';
        if ($debug && $detail !== '') {
            echo '<pre>', htmlspecialchars($detail), '</pre>';
        }
        echo $testLinks;
        exit;
    };

    // ---- ルーティング: パスは英数字・ハイフン・アンダースコアの区切りだけを受け付ける
    $path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
    if (!is_string($path)) {
        $fail(400, 'Bad Request');
    }
    if ($path === '/index') {
        // トップは / だけ(同じページを 2 つの URL で出さない)
        header('Location: /', true, 301);
        return;
    }
    if ($path === '/') {
        $path = '/index';
    }
    // </body> の直前(無ければ末尾)に差し込む
    $withFooter = static function (string $html) use ($testLinks): string {
        if ($testLinks === '') {
            return $html;
        }
        $i = strripos($html, '</body>');
        return $i === false ? $html . $testLinks : substr_replace($html, $testLinks, $i, 0);
    };
    // 適合テストの画面。検証用の設定のときだけ有効(本番では 404)
    if ($path === '/nodephp-test' && $debug) {
        ob_start();
        require __DIR__ . '/nodephp/tests/conformance/page.php';
        echo $withFooter((string)ob_get_clean());
        return;
    }
    $config = require __DIR__ . '/config.php';
    // トップ: 設定の HTML のファイルをそのまま出す
    if ($path === '/index' && is_string($config['top_page'] ?? null) && is_file($config['top_page'])) {
        header('Content-Type: text/html; charset=UTF-8');
        echo $withFooter((string)file_get_contents($config['top_page']));
        return;
    }
    $adminBase = '/' . $config['admin_path'];
    $siteUrl = rtrim((string)($config['site_url'] ?? ''), '/');
    if ($siteUrl !== '' && !preg_match('#^https?://[A-Za-z0-9.\-]+(:\d+)?$#', $siteUrl)) {
        $fail(500, 'Internal Server Error', 'config.php: site_url must be like https://example.com');
    }
    // Tailwind CSS(vendor/tailwindcss。CDN から読まない)。public_html/assets/tailwind.js があれば Web サーバーが直接返すので、ここには来ない
    if ($path === '/assets/tailwind.js') {
        header('Content-Type: text/javascript; charset=UTF-8');
        header('Cache-Control: public, max-age=86400');
        readfile(__DIR__ . '/vendor/tailwindcss/tailwind.js');
        return;
    }
    // robots.txt(管理画面のパスは書かない。書くと場所を教えることになる)
    if ($path === '/robots.txt') {
        header('Content-Type: text/plain; charset=UTF-8');
        echo "User-agent: *\nAllow: /\n", $siteUrl !== '' ? "\nSitemap: {$siteUrl}/sitemap.xml\n" : '';
        return;
    }
    // サイトマップ: URL の一覧は TS(routes/sitemap.ts の sitemap())が DB から作り、XML はここで組み立てる(値はすべてエスケープ)
    if ($path === '/sitemap.xml') {
        $sitemapFile = __DIR__ . '/routes/sitemap.ts';
    }
    $isAdmin = $path === $adminBase || str_starts_with($path, $adminBase . '/');
    if ($isAdmin && $path === $adminBase . '/') {
        $path = $adminBase;
    }
    // ログインの画面(ここだけはログインしていなくても開く)
    $loginPage = $isAdmin && $path === $adminBase . '/login';
    // ---- claude.ai のコネクター用の一時的な入口(OAuth。管理画面で発行し、1 時間で無効。TK 決定 2026-12-03)。
    // URL は <管理画面のパス>/mcp/c/<ランダムな 32 桁>(TK 決定: 起点は mcp/c の下でよい)。.htaccess は書き換えず、ここで振り分ける。
    //   <入口>                 MCP(この URL ごとに MCP の接続 Mcp-Session-Id を管理する)
    //   <入口>/authorize       許可の画面(管理画面の中)へ回す。client ID と戻り先が正しいときだけ
    //   <入口>/token           トークン
    //   <入口>/.well-known/... と /.well-known/...<入口のパス>   OAuth の情報(RFC 8414・9728)
    // ID が無い・期限切れなら、ここでは答えず、ふつうの処理に流す(管理画面のほかの無いページと同じ扱いになり、入口があることを見せない)
    $connector = null;
    $wk = '\.well-known/(oauth-protected-resource|oauth-authorization-server|openid-configuration)';
    $cBase = preg_quote($adminBase . '/mcp/c/', '#');
    if (preg_match('#^' . $cBase . '([0-9a-f]{32})(?:/(token|authorize)|/' . $wk . ')?$#', $path, $m)) {
        $connector = ['connector' => $m[1], 'route' => ($m[2] ?? '') !== '' ? $m[2] : match ($m[3] ?? '') {
            '' => 'mcp', 'oauth-protected-resource' => 'resource', default => 'server',
        }];
    } elseif (preg_match('#^/' . $wk . $cBase . '([0-9a-f]{32})$#', $path, $m)) {
        $connector = ['connector' => $m[2], 'route' => $m[1] === 'oauth-protected-resource' ? 'resource' : 'server'];
    }
    // ---- AI(MCP)の入口(管理画面のパスの下の /mcp)と、上の一時的な入口。セッションと CSRF は使わない。中身は routes/mcp.ts・routes/connector.ts
    if (($isAdmin && $path === $adminBase . '/mcp') || $connector !== null) {
        $mcpReply = static function (int $status, string $body = '', array $headers = []): never {
            while (ob_get_level() > 0) {
                ob_end_clean();
            }
            http_response_code($status);
            header('Cache-Control: no-store');
            foreach ($headers as $h) {
                header($h);
            }
            if ($body !== '') {
                header('Content-Type: application/json; charset=UTF-8');
                echo $body;
            }
            exit;
        };
        $rpcError = static fn(int $code, string $message): string => json_encode(['jsonrpc' => '2.0', 'id' => null, 'error' => ['code' => $code, 'message' => $message]]);
        $method = (string)($_SERVER['REQUEST_METHOD'] ?? 'GET');
        $route = $connector['route'] ?? 'mcp';
        // ブラウザから別のサイト経由で送らせない(DNS rebinding の対策。Origin が付いていれば、このサイトのものだけ)
        $origin = $_SERVER['HTTP_ORIGIN'] ?? null;
        $originOk = !(is_string($origin) && $origin !== ''
            && strcasecmp((string)parse_url($origin, PHP_URL_HOST) . (($p = parse_url($origin, PHP_URL_PORT)) ? ":{$p}" : ''), (string)($_SERVER['HTTP_HOST'] ?? '')) !== 0);
        $authz = (string)($_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '');
        $token = preg_match('/^Bearer\s+(\S+)$/i', trim($authz), $m) ? $m[1] : '';
        if ($connector === null) {
            // 通常の入口: 状態を持たない JSON の応答だけ(SSE の GET と、セッションを消す DELETE は使わない)
            if ($method !== 'POST') {
                $mcpReply(405, '', ['Allow: POST']);
            }
            if (!$originOk) {
                $mcpReply(403, $rpcError(-32600, 'Forbidden origin'));
            }
            if ($token === '') {
                $mcpReply(401, $rpcError(-32001, 'An API key is required (Authorization: Bearer <key>)'), ['WWW-Authenticate: Bearer realm="sitepress"']);
            }
        }
        // トークンの要求の client ID と secret(Basic 認証。RFC 6749 2.3.1 の決まりで、それぞれ URL エンコードされている)
        $basic = [];
        if ($route === 'token' && preg_match('/^Basic\s+([A-Za-z0-9+\/=]+)$/i', trim($authz), $m)) {
            $pair = base64_decode($m[1], true);
            if (is_string($pair) && str_contains($pair, ':')) {
                [$bi, $bs] = explode(':', $pair, 2);
                $basic = ['basicId' => urldecode($bi), 'basicSecret' => urldecode($bs)];
            }
        }
        $max = 8 * 1024 * 1024;
        $raw = $method === 'POST' ? (string)file_get_contents('php://input', false, null, 0, $max + 1) : '';
        if (strlen($raw) > $max) {
            $mcpReply(413, $rpcError(-32600, 'The request is too large'));
        }
        $sessionId = (string)($_SERVER['HTTP_MCP_SESSION_ID'] ?? '');
        Auth::configure((string)($config['data_dir'] ?? dirname(__DIR__, 2) . '/data'));
        Module::$uploads = new Sitepress\Uploads(
            (string)($config['uploads_dir'] ?? dirname(__DIR__) . '/assets/uploads'),
            (string)($config['uploads_url'] ?? '/assets/uploads'),
        );
        $engine = new NodePHP\Engine(__DIR__);
        $engine->setConsole(static function (string $level, string $text) use ($debug): void {
            if ($debug) {
                error_log("sitepress console.{$level}: {$text}");
            }
        });
        $engine->registerModule('sitepress', Module::exports($method, $path, false, $adminBase, false, $debug, $siteUrl,
            ['body' => $raw, 'token' => $token, 'ip' => (string)($_SERVER['REMOTE_ADDR'] ?? ''),
                'contentType' => (string)($_SERVER['CONTENT_TYPE'] ?? ''), 'method' => $method, 'originOk' => $originOk,
                'session' => strlen($sessionId) <= 128 ? $sessionId : ''] + ($connector ?? []) + $basic));
        ob_start();
        try {
            $ex = $engine->run(__DIR__ . ($route === 'mcp' ? '/routes/mcp.ts' : '/routes/connector.ts'));
            // export async function handle(): { status: number; body: string; retryAfter?: number; wwwAuthenticate?: string; allow?: string; location?: string; sessionId?: string; unknown?: boolean }
            $r = $engine->call($ex['handle']);
        } catch (\Throwable $e) {
            error_log('sitepress: mcp failed: ' . ($e instanceof JsThrow ? Rt::describeThrow($e) : get_class($e) . ': ' . $e->getMessage()));
            $mcpReply(500, $rpcError(-32603, 'Internal error'));
        }
        if (!$r instanceof JsObject || !is_int($r->p['status'] ?? null)) {
            $mcpReply(500, $rpcError(-32603, 'Internal error'));
        }
        if ($connector !== null && ($r->p['unknown'] ?? false) === true) {
            // 有効な入口ではない: ふつうのページの処理に流す
            ob_end_clean();
            unset($engine, $r, $ex);
            $connector = null;
        } else {
            $headers = [];
            $hv = static fn(string $k): ?string => is_string($r->p[$k] ?? null) && $r->p[$k] !== '' && !preg_match('/[\r\n]/', $r->p[$k]) ? $r->p[$k] : null;
            if (is_int($r->p['retryAfter'] ?? null)) {
                $headers[] = 'Retry-After: ' . $r->p['retryAfter'];
            }
            if (($www = $hv('wwwAuthenticate')) !== null) {
                $headers[] = 'WWW-Authenticate: ' . $www;
            } elseif ($r->p['status'] === 401) {
                $headers[] = 'WWW-Authenticate: Bearer realm="sitepress", error="invalid_token"';
            }
            if (($v = $hv('allow')) !== null) {
                $headers[] = 'Allow: ' . $v;
            }
            if (($v = $hv('sessionId')) !== null) {
                $headers[] = 'Mcp-Session-Id: ' . $v;
            }
            // 許可の画面(管理画面の中)へ回す。サイト内のパスだけ
            if (($v = $hv('location')) !== null && preg_match('#^/(?![/\\\\])[\x21-\x7E]*$#', $v)) {
                $headers[] = 'Location: ' . $v;
            }
            $mcpReply($r->p['status'], Rt::toStr($r->p['body'] ?? ''), $headers);
        }
    }
    // 管理画面の CSS・JS(決まったファイルだけ)
    if ($isAdmin && preg_match('#^/_assets/([a-z]+\.(css|js))$#', substr($path, strlen($adminBase)), $m)) {
        $file = __DIR__ . '/admin/assets/' . $m[1];
        if (!is_file($file)) {
            $fail(404, 'Page not found');
        }
        header('Content-Type: ' . ($m[2] === 'css' ? 'text/css' : 'text/javascript') . '; charset=UTF-8');
        header('Cache-Control: no-cache');
        readfile($file);
        return;
    }
    // 末尾の / は外して転送する(/ramen/ → /ramen)。管理画面の先頭(/sitepress_admin/)は上で扱っている
    if (!$isAdmin && strlen($path) > 1 && str_ends_with($path, '/') && preg_match('#^(?:/[A-Za-z0-9_-]{1,64}){1,8}/$#', $path)) {
        $q = (string)($_SERVER['QUERY_STRING'] ?? '');
        header('Location: ' . rtrim($path, '/') . ($q !== '' ? '?' . $q : ''), true, 301);
        return;
    }
    if (isset($sitemapFile)) {
        $pageFile = $sitemapFile;
    } elseif (!preg_match('#^(?:/[A-Za-z0-9_-]{1,64}){1,8}$#', $path)) {
        $fail(404, 'Page not found');
    } elseif ($isAdmin) {
        $rest = substr($path, strlen($adminBase));
        $pageFile = __DIR__ . '/admin/pages' . ($rest === '' || $rest === '/' ? '/index' : $rest) . '.ts';
    } elseif ($path === '/nodephp-demo' && $debug) {
        // NodePHP の動作確認ページ(pages/ には置かない。検証用の設定のときだけ開く)
        $pageFile = __DIR__ . '/demo/nodephp-demo.ts';
    } else {
        $pageFile = __DIR__ . '/pages' . $path . '.ts';
        // pages/ に無いパスは、DB の中身(記事・カテゴリー)のページ(routes/content.ts)に任せる。無ければそこで notFound()
        if (!is_file($pageFile)) {
            $pageFile = __DIR__ . '/routes/content.ts';
        }
    }
    if (!is_file($pageFile)) {
        $fail(404, 'Page not found');
    }

    // ---- メソッドと CSRF
    $method = (string)($_SERVER['REQUEST_METHOD'] ?? 'GET');
    if (!in_array($method, ['GET', 'HEAD', 'POST'], true)) {
        header('Allow: GET, HEAD, POST');
        $fail(405, 'Method Not Allowed');
    }
    $https = ($_SERVER['HTTPS'] ?? '') === 'on' || ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https';
    Session::configure($https);
    // マウスが乗った時点の先読みでは、セッションを書き換えさせない(書き込むとエラー。クリックのときに普通に取り直す)
    if (Stream::isPrefetch()) {
        Session::lock('during a prefetch request');
    }
    // ---- ログイン(#20): 管理画面は、ログインの画面のほかはログインしていないと開かない(ログインの画面へ転送する)
    Auth::configure((string)($config['data_dir'] ?? dirname(__DIR__, 2) . '/data'));
    $user = $isAdmin ? Auth::user() : null;
    if ($isAdmin && $user === null && !$loginPage) {
        $uri = (string)($_SERVER['REQUEST_URI'] ?? '');
        $next = $method === 'GET' && preg_match('#^/[\x21-\x7E]{0,500}$#', $uri) ? $uri : $adminBase;
        header('Cache-Control: no-store');
        header('Location: ' . $adminBase . '/login' . ($next !== $adminBase ? '?next=' . rawurlencode($next) : ''), true, 302);
        return;
    }
    if ($method === 'POST') {
        // 別のサイトから送られたフォームを拒む。Origin が付いていれば、このサイトのものか確かめる
        $origin = $_SERVER['HTTP_ORIGIN'] ?? null;
        if (is_string($origin) && $origin !== 'null'
            && strcasecmp((string)parse_url($origin, PHP_URL_HOST) . (($p = parse_url($origin, PHP_URL_PORT)) ? ":{$p}" : ''), (string)($_SERVER['HTTP_HOST'] ?? '')) !== 0) {
            $fail(403, 'Forbidden', 'POST from another origin: ' . $origin);
        }
        $sent = $_POST[Session::CSRF_FIELD] ?? ($_SERVER['HTTP_X_CSRF_TOKEN'] ?? null);
        if (!Session::csrfValid($sent)) {
            $fail(403, 'Forbidden', 'CSRF token is missing or invalid');
        }
    }

    // ---- TS から使える PHP 側の機能(セル)を登録する
    $engine = new NodePHP\Engine(__DIR__);
    $engine->setConsole(static function (string $level, string $text) use ($debug): void {
        if ($debug) {
            error_log("sitepress console.{$level}: {$text}");
        }
    });

    // 画像のアップロード先(#24)
    Module::$uploads = new Sitepress\Uploads(
        (string)($config['uploads_dir'] ?? dirname(__DIR__) . '/assets/uploads'),
        (string)($config['uploads_url'] ?? '/assets/uploads'),
    );
    // site.isAdmin は「管理画面で、ログインしている」とき(DB の書き込みはこのときだけ)
    $engine->registerModule('sitepress', Module::exports($method, $path, $isAdmin && $user !== null, $adminBase, $loginPage, $debug, $siteUrl));

    // ---- 実行
    // 出力は NodePHP の Stream に任せる(defer は流して出力、部分の要求には region の中身だけ)
    $send = static function (mixed $page) use ($isAdmin, $testLinks, $nonce): void {
        ob_end_clean();
        if ($isAdmin) {
            header('Cache-Control: no-store');
        }
        // 流している間にセッションのロックを持ち続けないよう、先に保存して閉じる(defer の中で書き込むとエラー)
        Session::closeForOutput();
        // フッターのテストページへのリンク(</body> の直前。部分の要求では region の外なので出ない)
        if ($testLinks !== '') {
            $parts = $page->in->parts;
            $done = false;
            for ($i = count($parts) - 1; $i >= 0 && !$done; $i--) {
                if (is_string($parts[$i]) && ($j = strripos($parts[$i], '</body>')) !== false) {
                    $parts[$i] = substr_replace($parts[$i], $testLinks, $j, 0);
                    $done = true;
                }
            }
            if (!$done) {
                $parts[] = $testLinks;
            }
            $page = Html::safe($parts);
        }
        (new Stream(
            null,
            $nonce,
            static fn(string $m) => error_log('sitepress: defer failed: ' . $m),
            '<p class="np-error" role="alert">この部分を表示できませんでした。</p>',
        ))->send($page, Stream::requestedRegion());
    };
    ob_start();
    try {
        $exports = $engine->run($pageFile);
        if (isset($sitemapFile)) {
            // export async function sitemap(): { loc: string; lastmod?: string }[](loc はサイト内のパス)
            $list = $engine->call($exports['sitemap']);
            ob_end_clean();
            header('Content-Type: application/xml; charset=UTF-8');
            $xml = '<?xml version="1.0" encoding="UTF-8"?>' . "\n" . '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' . "\n";
            foreach ($list instanceof JsArray ? $list->a : [] as $u) {
                $loc = $u instanceof JsObject ? Rt::toStr($u->p['loc'] ?? '') : '';
                if (!preg_match('#^/[\x21-\x7E]*$#', $loc)) {
                    continue;
                }
                $mod = $u->p['lastmod'] ?? null;
                $xml .= '<url><loc>' . htmlspecialchars($siteUrl . $loc, ENT_XML1 | ENT_QUOTES, 'UTF-8') . '</loc>'
                    . (is_string($mod) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $mod) ? "<lastmod>{$mod}</lastmod>" : '') . "</url>\n";
            }
            echo $xml, '</urlset>', "\n";
            return;
        }
        // export (async) function render(): SafeHtml … ページ全体を html`...` で組み立てる書き方
        $render = $exports['render'] ?? null;
        if ($render instanceof JsFunction) {
            $out = $engine->call($render);
            if (!Html::isSafe($out)) {
                $fail(500, 'Internal Server Error', "{$path}: render() must return html`...`");
            }
            $send($out);
            return;
        }
        $template = $exports['template'] ?? '';
        if (!is_string($template)) {
            $fail(500, 'Internal Server Error', "{$path}: 'template' must be a string");
        }
        $data = null;
        $setup = $exports['setup'] ?? null;
        if ($setup instanceof JsFunction) {
            $data = $engine->call($setup); // async の setup() は終わるまで待つ
        }
        $values = $data instanceof JsObject ? $data->p : [];
        // {{名前}} の位置に値を埋め込んだ安全な HTML にする(テンプレートそのものはソースに書いた HTML)
        $parts = [];
        foreach (preg_split('/(\{\{\s*[A-Za-z_][A-Za-z0-9_]*\s*\}\})/', $template, -1, PREG_SPLIT_DELIM_CAPTURE) as $i => $piece) {
            if ($i % 2 === 0) {
                Html::append($parts, Html::safe($piece));
            } else {
                Html::append($parts, $values[trim($piece, "{} \t")] ?? null);
            }
        }
        $send(Html::safe($parts));
    } catch (NotFound) {
        // 公開側の 404 は、サイトの見た目のページ(routes/notfound.ts)で出す。出せなければ簡単なページ
        if (!$isAdmin && !isset($sitemapFile)) {
            try {
                $nf = $engine->run(__DIR__ . '/routes/notfound.ts');
                $out = $engine->call($nf['render']);
                if (Html::isSafe($out)) {
                    http_response_code(404);
                    $send($out);
                    return;
                }
            } catch (\Throwable $e) {
                error_log('sitepress: notfound page failed: ' . $e->getMessage());
            }
        }
        $fail(404, 'Page not found');
    } catch (Redirect $r) {
        ob_end_clean();
        header('Location: ' . $r->location, true, $r->status);
    } catch (NodePHP\SyntaxError $e) {
        $fail(500, 'Internal Server Error', 'SyntaxError: ' . $e->getMessage());
    } catch (JsThrow $e) {
        $fail(500, 'Internal Server Error', 'Uncaught ' . Rt::describeThrow($e));
    } catch (LimitError $e) {
        $fail(500, 'Internal Server Error', 'LimitError: ' . $e->getMessage());
    } catch (\Throwable $e) {
        $fail(500, 'Internal Server Error', get_class($e) . ': ' . $e->getMessage() . ' at ' . $e->getFile() . ':' . $e->getLine());
    }
})();
