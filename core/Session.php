<?php
/**
 * セッションと CSRF トークン。
 *
 * - セッションは必要になったときだけ始める(読むだけのページで Cookie を発行しない)。
 * - Cookie は HttpOnly・SameSite=Lax、HTTPS のときは Secure。ID は PHP の strict モードで扱う。
 * - TS から保存できる値は 文字列・数値・真偽値・null だけ。
 * - CSRF トークンはセッションごとに 1 つ。POST はすべて入口(index.php)で照合する。
 * - 書き込みを禁じている間(先読みの要求・defer の中)に書き込むとエラーにする(黙って捨てない)。読むのはよい。
 */
declare(strict_types=1);

namespace Sitepress;

final class Session
{
    public const COOKIE = 'sitepress_sid';
    public const CSRF_FIELD = '_csrf';
    private const CSRF_KEY = '_sitepress_csrf';
    private const USER_PREFIX = 'u:';
    private const MAX_KEYS = 200;
    private const MAX_VALUE = 65536;

    private static bool $started = false;
    /** 書き込みを禁じている理由(null なら書き込める)。 */
    private static ?string $locked = null;

    /** これ以降の書き込みをエラーにする。$reason はエラーの文に入れる。 */
    public static function lock(string $reason): void
    {
        self::$locked ??= $reason;
    }

    /**
     * 出力を始める前に呼ぶ。セッションを保存して閉じ(流している間にロックを持たない)、以降の書き込みを禁じる。
     * まだ始めていなくても Cookie があれば読み込んでおく(ヘッダー送信後は始められないため、defer の中でも読めるように)。
     */
    public static function closeForOutput(): void
    {
        if (session_status() === PHP_SESSION_ACTIVE) {
            session_write_close();
        } elseif (!self::$started && self::hasCookie() && !headers_sent()) {
            if (!session_start(['read_and_close' => true])) {
                throw new \RuntimeException('session: failed to start');
            }
            self::$started = true;
        }
        self::lock('after the output has started (inside defer)');
    }

    private static function writable(): void
    {
        if (self::$locked !== null) {
            throw new SessionLocked('session: cannot be changed ' . self::$locked);
        }
    }

    public static function configure(bool $https): void
    {
        ini_set('session.use_strict_mode', '1');
        ini_set('session.use_only_cookies', '1');
        ini_set('session.use_trans_sid', '0');
        ini_set('session.cookie_httponly', '1');
        ini_set('session.gc_maxlifetime', '7200');
        session_name(self::COOKIE);
        session_set_cookie_params([
            'lifetime' => 0,
            'path' => '/',
            'secure' => $https,
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
        session_cache_limiter('nocache');
    }

    /** Cookie が来ているか(セッションを始めずに確かめる)。 */
    public static function hasCookie(): bool
    {
        return isset($_COOKIE[self::COOKIE]) && is_string($_COOKIE[self::COOKIE]);
    }

    public static function start(): void
    {
        if (self::$started) {
            return;
        }
        self::writable(); // 新しいセッションを始めると Cookie を発行する(書き込みにあたる)
        self::open();
    }

    private static function open(): void
    {
        if (headers_sent()) {
            throw new \RuntimeException('session: headers already sent');
        }
        if (!session_start()) {
            throw new \RuntimeException('session: failed to start');
        }
        self::$started = true;
    }

    /** Cookie があるときだけ始める。無ければ false。 */
    private static function resume(): bool
    {
        if (!self::$started && self::hasCookie()) {
            self::open(); // 続きのセッションを読むだけなら、書き込みを禁じていてもよい
        }
        return self::$started;
    }

    public static function get(string $key): string|int|float|bool|null
    {
        return self::resume() ? ($_SESSION[self::USER_PREFIX . $key] ?? null) : null;
    }

    /** PHP 側だけが使う値(ログインの状態など)。TS の session からは見えない(TS のキーには接頭辞が付く) */
    public static function raw(string $key): mixed
    {
        return self::resume() ? ($_SESSION[$key] ?? null) : null;
    }

    public static function setRaw(string $key, mixed $value): void
    {
        self::writable();
        self::start();
        $_SESSION[$key] = $value;
    }

    public static function set(string $key, string|int|float|bool|null $value): void
    {
        if ($key === '' || strlen($key) > 128) {
            throw new \InvalidArgumentException('session: key must be 1-128 bytes');
        }
        if (is_string($value) && strlen($value) > self::MAX_VALUE) {
            throw new \InvalidArgumentException('session: value is too long');
        }
        self::writable();
        self::start();
        if (!array_key_exists(self::USER_PREFIX . $key, $_SESSION) && count($_SESSION) >= self::MAX_KEYS) {
            throw new \InvalidArgumentException('session: too many keys');
        }
        $_SESSION[self::USER_PREFIX . $key] = $value;
    }

    public static function delete(string $key): void
    {
        self::writable();
        if (self::resume()) {
            unset($_SESSION[self::USER_PREFIX . $key]);
        }
    }

    /** 読んで消す(一度だけ出すメッセージ用)。 */
    public static function pull(string $key): string|int|float|bool|null
    {
        self::writable();
        $v = self::get($key);
        self::delete($key);
        return $v;
    }

    /** ログインの前後で呼ぶ。ID を新しくして、固定化攻撃を防ぐ。CSRF トークンも作り直す。 */
    public static function regenerate(): void
    {
        self::writable();
        self::start();
        session_regenerate_id(true);
        unset($_SESSION[self::CSRF_KEY]);
    }

    public static function destroy(): void
    {
        self::writable();
        if (!self::resume()) {
            return;
        }
        $_SESSION = [];
        $p = session_get_cookie_params();
        setcookie(self::COOKIE, '', [
            'expires' => time() - 3600,
            'path' => $p['path'],
            'secure' => $p['secure'],
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
        session_destroy();
        self::$started = false;
    }

    public static function csrfToken(): string
    {
        self::start();
        $t = $_SESSION[self::CSRF_KEY] ?? null;
        if (!is_string($t) || strlen($t) !== 64) {
            self::writable();
            $t = bin2hex(random_bytes(32));
            $_SESSION[self::CSRF_KEY] = $t;
        }
        return $t;
    }

    public static function csrfValid(mixed $sent): bool
    {
        if (!is_string($sent) || strlen($sent) !== 64 || !self::resume()) {
            return false;
        }
        $t = $_SESSION[self::CSRF_KEY] ?? null;
        return is_string($t) && hash_equals($t, $sent);
    }
}

/** 書き込みを禁じている間に書き込もうとした。TS の try/catch では捕まえられない。 */
final class SessionLocked extends \LogicException
{
}
