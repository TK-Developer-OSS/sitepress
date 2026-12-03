<?php
/**
 * TS から import { ... } from 'sitepress' で使える機能(セル)をまとめて作る。
 * ここに足したものは types/sitepress.d.ts にも型を書くこと。
 */
declare(strict_types=1);

namespace Sitepress;

use LogicPHP\LogicChain\JsArray;
use LogicPHP\LogicChain\JsObject;
use LogicPHP\LogicChain\NativeFunction;
use LogicPHP\LogicChain\Rt;
use LogicPHP\LogicChain\Undef;
use NodePHP\Web\Html;

/** redirect() が処理を打ち切るための合図。TS の try/catch では捕まえられない。 */
final class Redirect extends \Exception
{
    public function __construct(public string $location, public int $status)
    {
        parent::__construct('redirect');
    }
}

/** notFound() が処理を打ち切るための合図(404 を返す)。TS の try/catch では捕まえられない。 */
final class NotFound extends \Exception
{
}

final class Module
{
    private const MAX_FIELD = 1048576; // フォームの 1 項目の上限(1MB)
    /** claude.ai のコネクターの OAuth の戻り先(これ以外へは認可コードを渡さない) */
    private const CLIENT_REDIRECTS = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'];

    /** 画像のアップロード先(入口が設定から作る。無ければ uploads は使えない) */
    public static ?Uploads $uploads = null;

    /** site のオブジェクト。AI(MCP)の入口で鍵の認証が通ったら isAdmin を真にする */
    private static ?JsObject $site = null;

    /** @return array<string,mixed> */
    /**
     * @param bool $admin 管理画面のリクエストか。false のときは DB の書き込みを渡さず、読めるのも公開中のレコードだけ。
     */
    /**
     * @param bool $debug 検証用の設定(SITEPRESS_DEBUG=1)か
     * @param bool $loginPage 管理画面のログインの画面か(まだログインしていない。auth.login と users 表の読み込みはここだけで使える)
     * @param array{body:string,token:string,ip:string,contentType:string,method:string,originOk:bool,session:string,connector?:string,route?:string,basicId?:string,basicSecret?:string}|null $mcp AI(MCP)の入口のリクエスト(送られた本文・Bearer の鍵・IP。一時的な入口ならその ID と部分、トークンの要求の Basic 認証)。そのほかは null
     */
    public static function exports(string $method, string $path, bool $admin = false, string $adminBase = '', bool $loginPage = false, bool $debug = false, string $siteUrl = '', ?array $mcp = null): array
    {
        self::$site = self::object(['adminBase' => $adminBase, 'isAdmin' => $admin, 'isLoginPage' => $loginPage, 'isDebug' => $debug, 'url' => $siteUrl, 'isMcp' => $mcp !== null]);
        return [
            'site' => self::$site,
            'auth' => self::auth($admin, $loginPage),
            'uploads' => self::uploads(),
            'mcp' => self::mcp($mcp, $admin),
            'request' => self::request($method, $path),
            'redirect' => self::fn('redirect', static function (array $a): never {
                $to = Rt::toStr(Rt::arg($a, 0));
                $status = Rt::arg($a, 1);
                $status = in_array($status, [301, 302, 303, 307, 308], true) ? $status : 302;
                // サイト内のパスだけを許す(外部サイトへの転送とヘッダー改行の混入を防ぐ)
                if (!preg_match('#^/(?![/\\\\])[\x21-\x7E]*$#', $to)) {
                    throw Rt::err('Error', 'redirect: only a path inside this site is allowed');
                }
                throw new Redirect($to, $status);
            }),
            'notFound' => self::fn('notFound', static function (): never {
                throw new NotFound('not found');
            }),
            'escapeHtml' => self::fn('escapeHtml', static fn(array $a) => Html::escape(Rt::toStr(Rt::arg($a, 0)))),
            'html' => Html::tag(),
            'HTML' => self::object([
                'escape' => self::fn('escape', static fn(array $a) => Html::escape(Rt::toStr(Rt::arg($a, 0)))),
                'csrfToken' => self::sessionFn('csrfToken', static fn() => Session::csrfToken()),
                'csrfField' => self::sessionFn('csrfField', static fn() => Html::safe(
                    '<input type="hidden" name="' . Session::CSRF_FIELD . '" value="' . Session::csrfToken() . '">'
                )),
                'isSafe' => self::fn('isSafe', static fn(array $a) => Html::isSafe(Rt::arg($a, 0))),
                'sanitize' => self::fn('sanitize', static function (array $a) {
                    $v = Rt::arg($a, 0);
                    if ($v === null || $v === Undef::U) {
                        return Html::safe('');
                    }
                    // 2 つ目の引数: { 名前: 安全な HTML } を <sp-slot name="名前"> に入れる
                    $slots = [];
                    $s = Rt::arg($a, 1);
                    if ($s instanceof JsObject && !Html::isSafe($s)) {
                        foreach ($s->p as $k => $x) {
                            if (!Html::isSafe($x)) {
                                throw Rt::err('TypeError', 'HTML.sanitize: slot values must be safe HTML');
                            }
                            $str = '';
                            foreach ($x->in->parts as $part) {
                                if (!is_string($part)) {
                                    throw Rt::err('TypeError', 'HTML.sanitize: slot values cannot contain defer() or region()');
                                }
                                $str .= $part;
                            }
                            $slots[(string) $k] = $str;
                        }
                    } elseif ($s !== Undef::U && $s !== null) {
                        throw Rt::err('TypeError', 'HTML.sanitize: slots must be an object');
                    }
                    try {
                        return Html::safe(Sanitize::html(Rt::toStr($v), $slots));
                    } catch (\LengthException) {
                        throw Rt::err('RangeError', 'HTML.sanitize: input is too long');
                    }
                }),
                'text' => self::fn('text', static fn(array $a) => Sanitize::text(Sanitize::html(Rt::toStr(Rt::arg($a, 0))))),
                // 保存用: サニタイズした HTML を文字列で返す(DB に入れる値。出力するときは HTML.sanitize で安全な HTML にする)
                'clean' => self::fn('clean', static function (array $a) {
                    try {
                        return Sanitize::html(Rt::toStr(Rt::arg($a, 0)));
                    } catch (\LengthException) {
                        throw Rt::err('RangeError', 'HTML.clean: input is too long');
                    }
                }),
            ]),
            'session' => self::object([
                'get' => self::sessionFn('get', static fn(array $a) => Session::get(self::key($a)) ?? Undef::U),
                'set' => self::sessionFn('set', static function (array $a) {
                    Session::set(self::key($a), self::scalar(Rt::arg($a, 1)));
                    return Undef::U;
                }),
                'delete' => self::sessionFn('delete', static function (array $a) {
                    Session::delete(self::key($a));
                    return Undef::U;
                }),
                'pull' => self::sessionFn('pull', static fn(array $a) => Session::pull(self::key($a)) ?? Undef::U),
                'regenerate' => self::sessionFn('regenerate', static function () {
                    Session::regenerate();
                    return Undef::U;
                }),
                'destroy' => self::sessionFn('destroy', static function () {
                    Session::destroy();
                    return Undef::U;
                }),
            ]),
        ];
    }

    private static function request(string $method, string $path): JsObject
    {
        $body = new JsObject();
        if ($method === 'POST') {
            foreach ($_POST as $k => $v) {
                $k = (string)$k;
                if ($k === Session::CSRF_FIELD) {
                    continue;
                }
                if (is_string($v)) {
                    if (strlen($v) <= self::MAX_FIELD) {
                        $body->p[$k] = self::text($v);
                    }
                } elseif (is_array($v) && array_is_list($v)) {
                    // name="tags[]" のような複数の値
                    $list = [];
                    foreach ($v as $x) {
                        if (is_string($x) && strlen($x) <= self::MAX_FIELD) {
                            $list[] = self::text($x);
                        }
                    }
                    $body->p[$k] = new JsArray($list);
                }
            }
        }
        $cookies = new JsObject();
        foreach ($_COOKIE as $k => $v) {
            // セッション ID は TS に見せない
            if (is_string($v) && $k !== Session::COOKIE && strlen($v) <= 4096) {
                $cookies->p[(string)$k] = self::text($v);
            }
        }
        $req = new JsObject();
        $req->p = [
            'method' => $method,
            'path' => $path,
            'query' => self::query(),
            'body' => $body,
            'cookies' => $cookies,
        ];
        $req->frozen = true;
        foreach (['query', 'body', 'cookies'] as $k) {
            $req->p[$k]->frozen = true;
        }
        return $req;
    }

    private static function query(): JsObject
    {
        $q = new JsObject();
        foreach ($_GET as $k => $v) {
            if (is_string($v) && strlen($v) <= 4096) {
                $q->p[(string)$k] = self::text($v);
            }
        }
        return $q;
    }

    /** 壊れた UTF-8 は置き換え文字にする(後の処理で文字化けやエラーを起こさないように)。 */
    private static function text(string $s): string
    {
        return mb_check_encoding($s, 'UTF-8') ? $s : mb_scrub($s, 'UTF-8');
    }

    private static function key(array $a): string
    {
        $k = Rt::arg($a, 0);
        if (!is_string($k) || $k === '' || strlen($k) > 128) {
            throw Rt::err('TypeError', 'session: key must be a string of 1-128 bytes');
        }
        return $k;
    }

    private static function scalar(mixed $v): string|int|float|bool|null
    {
        if ($v === Undef::U) {
            return null;
        }
        if (is_string($v)) {
            if (strlen($v) > 65536) {
                throw Rt::err('RangeError', 'session: value is too long');
            }
            return $v;
        }
        if ($v === null || is_bool($v) || is_int($v) || is_float($v)) {
            return $v;
        }
        throw Rt::err('TypeError', 'session: only string, number, boolean or null can be stored');
    }

    private static function fn(string $name, \Closure $f): NativeFunction
    {
        return new NativeFunction($name, $f);
    }

    /** セッションの関数。書き込みを禁じている間の書き込みは、TS の Error にする(その defer だけが失敗する)。 */
    private static function sessionFn(string $name, \Closure $f): NativeFunction
    {
        return new NativeFunction($name, static function (array $a) use ($f) {
            try {
                return $f($a);
            } catch (SessionLocked $e) {
                throw Rt::err('Error', $e->getMessage());
            }
        });
    }

    /** ログイン(#20)。照合・セッション・試行回数の制限は PHP(Auth)。ユーザーの表を読むのは TS */
    private static function auth(bool $admin, bool $loginPage): JsObject
    {
        $only = static function (bool $allowed, string $what): void {
            if (!$allowed) {
                throw Rt::err('Error', "auth.{$what}: not allowed here");
            }
        };
        $password = static function (array $a, int $i): string {
            $v = Rt::arg($a, $i);
            if (!is_string($v) || strlen($v) > 1024) {
                throw Rt::err('TypeError', 'auth: password must be a string (up to 1024 bytes)');
            }
            return $v;
        };
        return self::object([
            'user' => self::sessionFn('user', static function () {
                $u = Auth::user();
                return $u === null ? null : self::object(['id' => $u['id'], 'login' => $u['login'], 'name' => $u['name']]);
            }),
            'login' => self::sessionFn('login', static function (array $a) use ($only, $password, $loginPage) {
                $only($loginPage, 'login');
                $login = Rt::toStr(Rt::arg($a, 0));
                $pw = $password($a, 1);
                $u = Rt::arg($a, 2);
                $user = null;
                if ($u instanceof JsObject) {
                    $id = $u->p['id'] ?? null;
                    if (!is_int($id) && !(is_float($id) && floor($id) === $id)) {
                        throw Rt::err('TypeError', 'auth.login: user.id must be an integer');
                    }
                    $user = ['id' => (int)$id, 'login' => Rt::toStr($u->p['login'] ?? ''), 'name' => Rt::toStr($u->p['name'] ?? ''), 'hash' => Rt::toStr($u->p['hash'] ?? '')];
                }
                return Auth::attempt($login, $pw, $user, (string)($_SERVER['REMOTE_ADDR'] ?? ''));
            }),
            'logout' => self::sessionFn('logout', static function () use ($only, $admin) {
                $only($admin, 'logout');
                Auth::logout();
                return Undef::U;
            }),
            'hash' => self::fn('hash', static function (array $a) use ($only, $password, $admin, $loginPage) {
                $only($admin || $loginPage, 'hash');
                return Auth::hash($password($a, 0));
            }),
            'verify' => self::fn('verify', static function (array $a) use ($only, $password, $admin) {
                $only($admin, 'verify');
                return Auth::verify($password($a, 0), Rt::toStr(Rt::arg($a, 1)));
            }),
            'refresh' => self::sessionFn('refresh', static function (array $a) use ($only, $admin) {
                $only($admin, 'refresh');
                Auth::refresh(Rt::toStr(Rt::arg($a, 0)), Rt::toStr(Rt::arg($a, 1)), Rt::arg($a, 2) === true);
                return Undef::U;
            }),
        ]);
    }

    /** 画像のアップロード(#24)。管理画面でログインしているとき(AI の入口では鍵の認証が通ったあと)だけ */
    private static function uploads(): JsObject
    {
        $get = static function (string $what): Uploads {
            if (!self::isAdminNow() || self::$uploads === null) {
                throw Rt::err('Error', "uploads.{$what}: not allowed here");
            }
            return self::$uploads;
        };
        $item = static fn(array $f): JsObject => self::object(array_map(static fn($v) => $v, $f));
        return self::object([
            'limit' => self::fn('limit', static fn() => Uploads::limit()),
            'save' => self::fn('save', static function (array $a) use ($get, $item) {
                $r = $get('save')->saveFromRequest(Rt::toStr(Rt::arg($a, 0)));
                if ($r === null) {
                    return null;
                }
                return is_string($r) ? self::object(['ok' => false, 'error' => $r]) : self::object(['ok' => true, 'file' => $item($r)]);
            }),
            'saveBase64' => self::fn('saveBase64', static function (array $a) use ($get, $item) {
                $v = Rt::arg($a, 0);
                if (!is_string($v)) {
                    throw Rt::err('TypeError', 'uploads.saveBase64: data must be a string');
                }
                $r = $get('saveBase64')->saveBase64($v);
                return is_string($r) ? self::object(['ok' => false, 'error' => $r]) : self::object(['ok' => true, 'file' => $item($r)]);
            }),
            'list' => self::fn('list', static function () use ($get, $item) {
                return new JsArray(array_map($item, $get('list')->list()));
            }),
            'delete' => self::fn('delete', static fn(array $a) => $get('delete')->delete(Rt::toStr(Rt::arg($a, 0)))),
        ]);
    }

    private static function isAdminNow(): bool
    {
        return self::$site !== null && (self::$site->p['isAdmin'] ?? false) === true;
    }

    /**
     * AI(MCP)の入口。鍵の照合は PHP(Auth::attemptKey)、鍵の行を DB から引くのは TS(db.apiKeys.forPrefix)。
     * 照合が通ると site.isAdmin が真になり、auth.user() は鍵のユーザーになる。
     * newKey は管理画面(ログイン中)で鍵を作るときだけ。
     */
    private static function mcp(?array $req, bool $admin): JsObject
    {
        $only = static function (string $what) use ($req): array {
            if ($req === null) {
                throw Rt::err('Error', "mcp.{$what}: only in the MCP endpoint");
            }
            return $req;
        };
        return self::object([
            'body' => self::fn('body', static fn() => self::text($only('body')['body'])),
            'ip' => self::fn('ip', static fn() => $only('ip')['ip']),
            /** 要求のメソッド(一時的な入口はメソッドの検査も TS で行う。入口でなければ 404 と同じに見せるため) */
            'method' => self::fn('method', static fn() => $only('method')['method'] ?? 'POST'),
            /** Origin が無いか、このサイトのものか */
            'originOk' => self::fn('originOk', static fn() => ($only('originOk')['originOk'] ?? true) === true),
            /** 送られた MCP の接続 ID(Mcp-Session-Id。無ければ '') */
            'session' => self::fn('session', static fn() => self::text($only('session')['session'] ?? '')),
            'hasToken' => self::fn('hasToken', static fn() => $only('hasToken')['token'] !== ''),
            'keyPrefix' => self::fn('keyPrefix', static fn() => Auth::keyPrefix($only('keyPrefix')['token'])),
            'authorize' => self::fn('authorize', static function (array $a) use ($only) {
                $r = $only('authorize');
                $row = Rt::arg($a, 0);
                $user = null;
                if ($row instanceof JsObject) {
                    $int = static function (mixed $v): int {
                        if (!is_int($v) && !(is_float($v) && floor($v) === $v)) {
                            throw Rt::err('TypeError', 'mcp.authorize: id must be an integer');
                        }
                        return (int)$v;
                    };
                    $user = ['id' => $int($row->p['id'] ?? null), 'user_id' => $int($row->p['user_id'] ?? null),
                        'login' => Rt::toStr($row->p['login'] ?? ''), 'name' => Rt::toStr($row->p['name'] ?? ''), 'hash' => Rt::toStr($row->p['hash'] ?? '')];
                }
                $res = Auth::attemptKey($r['token'], $user, $r['ip']);
                if ($res === 0) {
                    self::$site->p['isAdmin'] = true;
                }
                return $res;
            }),
            // ---- claude.ai のコネクター用の一時的な入口(OAuth)
            /** この要求の一時的な入口の ID(管理画面のパス/mcp/c/<ID>)。通常の /mcp なら null */
            'connector' => self::fn('connector', static fn() => $only('connector')['connector'] ?? null),
            /** 一時的な入口のどの部分か: mcp | resource(保護されたリソースの情報) | server(認可サーバーの情報) | token */
            'route' => self::fn('route', static fn() => $only('route')['route'] ?? 'mcp'),
            /** トークンの要求のフォーム(application/x-www-form-urlencoded)。Basic 認証の client ID と secret は basicId・basicSecret に入れる */
            'form' => self::fn('form', static function () use ($only) {
                $r = $only('form');
                $o = new JsObject();
                if (str_starts_with(strtolower((string)($r['contentType'] ?? '')), 'application/x-www-form-urlencoded')) {
                    parse_str($r['body'], $f);
                    foreach ($f as $k => $v) {
                        if (is_string($v) && strlen($v) <= 4096) {
                            $o->p[(string)$k] = self::text($v);
                        }
                    }
                }
                foreach (['basicId', 'basicSecret'] as $k) {
                    if (isset($r[$k])) {
                        $o->p[$k] = self::text($r[$k]);
                    }
                }
                $o->frozen = true;
                return $o;
            }),
            /** 秘密の値をハッシュと照合する(失敗は IP ごとに数える)。0 なら一致、-1 は違う、正の数は待つ秒数 */
            'check' => self::fn('check', static function (array $a) use ($only) {
                $r = $only('check');
                return Auth::checkSecret(Rt::toStr(Rt::arg($a, 0)), Rt::toStr(Rt::arg($a, 1)), $r['ip']);
            }),
            /** ランダムな値(16 進)。bytes は 8〜32 */
            'randomHex' => self::fn('randomHex', static function (array $a) {
                $n = Rt::arg($a, 0);
                if (!is_int($n) && !(is_float($n) && floor($n) === $n)) {
                    throw Rt::err('TypeError', 'mcp.randomHex: bytes must be an integer');
                }
                return bin2hex(random_bytes(max(8, min(32, (int)$n))));
            }),
            'sha256' => self::fn('sha256', static fn(array $a) => hash('sha256', Rt::toStr(Rt::arg($a, 0)))),
            'pkceS256' => self::fn('pkceS256', static fn(array $a) => Auth::pkceS256(Rt::toStr(Rt::arg($a, 0)))),
            /** claude.ai の戻り先として認める URL か(決まった URL だけ) */
            'isClientRedirect' => self::fn('isClientRedirect', static fn(array $a) => in_array(Rt::toStr(Rt::arg($a, 0)), self::CLIENT_REDIRECTS, true)),
            /**
             * claude.ai の戻り先へ転送する(管理画面の同意の画面から。redirect() はサイトの外へは転送しないため、これだけ別にする)。
             * 転送先は決まった URL に、クエリ(code・state など)を付けたものだけ
             */
            'redirectClient' => self::fn('redirectClient', static function (array $a) use ($admin, $req): never {
                if (!$admin || $req !== null) {
                    throw Rt::err('Error', 'mcp.redirectClient: only in the admin');
                }
                $base = Rt::toStr(Rt::arg($a, 0));
                $q = Rt::arg($a, 1);
                if (!in_array($base, self::CLIENT_REDIRECTS, true)) {
                    throw Rt::err('Error', 'mcp.redirectClient: not an allowed redirect URL');
                }
                $params = [];
                if ($q instanceof JsObject) {
                    foreach ($q->p as $k => $v) {
                        if (is_string($v)) {
                            $params[(string)$k] = $v;
                        }
                    }
                }
                throw new Redirect($base . ($params ? '?' . http_build_query($params, '', '&', PHP_QUERY_RFC3986) : ''), 302);
            }),
            'newKey' => self::fn('newKey', static function () use ($admin, $req) {
                if (!$admin || $req !== null) {
                    throw Rt::err('Error', 'mcp.newKey: only in the admin');
                }
                return self::object(Auth::newKey());
            }),
        ]);
    }

    /** @param array<string,mixed> $props */
    private static function object(array $props): JsObject
    {
        $o = new JsObject();
        $o->p = $props;
        $o->frozen = true;
        return $o;
    }
}
