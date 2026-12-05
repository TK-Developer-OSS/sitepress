<?php
/**
 * 管理画面のログイン(#20)。認証とセッションは PHP のセルで扱う(SITEPRESS.md 3 章)。
 *
 * - パスワードは password_hash / password_verify(PASSWORD_DEFAULT)。ユーザーが無いときも同じ時間がかかるよう、ダミーのハッシュで照合する。
 * - ログインに成功したらセッション ID を作り直す(固定化攻撃の防止)。CSRF トークンも作り直される。
 * - 試行回数の制限: 同じ IP か同じログイン名で 15 分に 5 回失敗したら、15 分ログインできない。成功するとそのログイン名の記録は消す(IP の記録は残す)。
 *   記録は DB の外のファイル(data/auth/)。値はハッシュにして持つ(IP やログイン名をそのまま書かない)。
 * - ログインの状態は 12 時間で切れる(セッション自体は 2 時間操作が無ければ切れる)。
 * - パスワードを変えたら、ほかの場所のセッションを切る(OWASP ASVS 3.3)。ユーザーごとの「世代」を data/auth/ のファイルに持ち、
 *   ログインのときの世代をセッションに入れる。パスワードの変更で世代を 1 つ進め、本人のセッションだけ新しい世代に合わせる。
 *   user() は DB を引かないので、照合はこの小さなファイルを 1 つ読むだけ。
 * - ユーザーの表(users)は TS の DB の層が読む。ここはハッシュの照合とセッションだけを受け持つ。
 */
declare(strict_types=1);

namespace Sitepress;

final class Auth
{
    private const KEY = '_sitepress_auth';
    public const LIFETIME = 43200;
    public const MAX_FAILURES = 5;
    public const WINDOW = 900;
    /** ユーザーが無いときに照合するダミー(password_hash('x') の結果。時間をそろえるためだけ) */
    private const DUMMY_HASH = '$2y$10$CwOgTrxauchjQFFB3PBx..DUBLA7a8de8LV9LXIOTyqv/C84OcvFm';

    private static ?string $dir = null;

    /** AI(MCP)の入口で、鍵で認証したユーザー(セッションは使わない)。設定されていれば user() はこれを返す */
    private static ?array $actor = null;

    /** 試行回数を記録するディレクトリ(公開ディレクトリの外) */
    public static function configure(string $dataDir): void
    {
        self::$dir = rtrim($dataDir, '/') . '/auth';
    }

    /** @return array{id:int,login:string,name:string}|null ログイン中のユーザー */
    public static function user(): ?array
    {
        if (self::$actor !== null) {
            return self::$actor;
        }
        if (!Session::hasCookie()) {
            return null;
        }
        $a = Session::raw(self::KEY);
        if (!is_array($a) || !is_int($a['id'] ?? null) || !is_int($a['at'] ?? null)) {
            return null;
        }
        if (time() - $a['at'] > self::LIFETIME) {
            return null;
        }
        if (($a['g'] ?? 0) !== self::generation($a['id'])) {
            return null;
        }
        return ['id' => $a['id'], 'login' => (string)($a['login'] ?? ''), 'name' => (string)($a['name'] ?? '')];
    }

    /**
     * AI(MCP)の入口の鍵を照合する。鍵は推測できない長さのランダムな値なので、ハッシュは SHA-256(password_hash は使わない)。
     * 失敗は IP ごとに数え、ログインと同じく 15 分に 5 回で 15 分止める。
     * @param array{id:int,user_id:int,login:string,name:string,hash:string}|null $row 鍵の先頭で引いた行(無ければ null)
     * @return int 0 なら成功(以後 user() はこの鍵のユーザー)。-1 は鍵が違う。正の数は使えるまでの秒数
     */
    public static function attemptKey(string $token, ?array $row, string $ip): int
    {
        $k = 'mcp-ip:' . $ip;
        $wait = self::locked($k);
        if ($wait > 0) {
            return $wait;
        }
        $ok = $row !== null && hash_equals($row['hash'], hash('sha256', $token));
        if (!$ok) {
            self::fail($k);
            return -1;
        }
        self::$actor = ['id' => $row['user_id'], 'login' => $row['login'], 'name' => $row['name']];
        return 0;
    }

    /**
     * 秘密の値(client secret・認可コード)をハッシュと照合する。失敗は鍵と同じく IP ごとに数えて止める。user() は変えない。
     * @return int 0 なら一致。-1 は違う。正の数は使えるまでの秒数
     */
    public static function checkSecret(string $value, string $hash, string $ip): int
    {
        $k = 'mcp-ip:' . $ip;
        $wait = self::locked($k);
        if ($wait > 0) {
            return $wait;
        }
        if ($value === '' || $hash === '' || !hash_equals($hash, hash('sha256', $value))) {
            self::fail($k);
            return -1;
        }
        return 0;
    }

    /** PKCE の S256(base64url(SHA-256(verifier))) */
    public static function pkceS256(string $verifier): string
    {
        return rtrim(strtr(base64_encode(hash('sha256', $verifier, true)), '+/', '-_'), '=');
    }

    /** @return array{token:string,prefix:string,hash:string} 新しい鍵(sp_<先頭 12 桁>_<48 桁>) */
    public static function newKey(): array
    {
        $prefix = bin2hex(random_bytes(6));
        $token = 'sp_' . $prefix . '_' . bin2hex(random_bytes(24));
        return ['token' => $token, 'prefix' => $prefix, 'hash' => hash('sha256', $token)];
    }

    /** 鍵の形('sp_' + 12 桁 + '_' + 48 桁)なら先頭の 12 桁、違えば null */
    public static function keyPrefix(string $token): ?string
    {
        return preg_match('/^sp_([0-9a-f]{12})_[0-9a-f]{48}$/', $token, $m) ? $m[1] : null;
    }

    public static function hash(string $password): string
    {
        return password_hash($password, PASSWORD_DEFAULT);
    }

    public static function verify(string $password, string $hash): bool
    {
        return $hash !== '' && password_verify($password, $hash);
    }

    /**
     * ログインを試す。$user は TS が users 表から引いたもの(無ければ null)。
     * @param array{id:int,login:string,name:string,hash:string}|null $user
     * @return int 0 なら成功。-1 は名前かパスワードが違う。正の数は、ログインできるまでの秒数(試行回数の制限)
     */
    public static function attempt(string $login, string $password, ?array $user, string $ip): int
    {
        $keys = ['ip:' . $ip, 'login:' . strtolower($login)];
        $wait = 0;
        foreach ($keys as $k) {
            $wait = max($wait, self::locked($k));
        }
        if ($wait > 0) {
            return $wait;
        }
        $ok = password_verify($password, $user !== null && $user['hash'] !== '' ? $user['hash'] : self::DUMMY_HASH) && $user !== null;
        if (!$ok) {
            foreach ($keys as $k) {
                self::fail($k);
            }
            return -1;
        }
        self::clear('login:' . strtolower($login));
        Session::regenerate();
        Session::setRaw(self::KEY, ['id' => $user['id'], 'login' => $user['login'], 'name' => $user['name'], 'at' => time(), 'g' => self::generation($user['id'])]);
        return 0;
    }

    /** 表示名などを変えたとき(セッションの中の値を合わせる)。パスワードを変えたときは ID も作り直し、世代を進めてほかの場所のセッションを切る */
    public static function refresh(string $login, string $name, bool $regenerate): void
    {
        $u = self::user();
        if ($u === null) {
            return;
        }
        $a = Session::raw(self::KEY);
        $g = is_array($a) ? (int)($a['g'] ?? 0) : 0;
        if ($regenerate) {
            $g = self::bumpGeneration($u['id']);
            Session::regenerate();
        }
        Session::setRaw(self::KEY, ['id' => $u['id'], 'login' => $login, 'name' => $name, 'at' => is_array($a) ? (int)$a['at'] : time(), 'g' => $g]);
    }

    // ---- セッションの世代(パスワードの変更でほかの場所のセッションを切る)

    /** 世代のファイル(試行回数の記録 *.json とは別の拡張子。記録を消しても世代は消えない) */
    private static function generationFile(int $id): ?string
    {
        $f = self::file('gen:' . $id);
        return $f === null ? null : substr($f, 0, -5) . '.gen';
    }

    /** ユーザーの今の世代(ファイルが無ければ 0) */
    private static function generation(int $id): int
    {
        $f = self::generationFile($id);
        if ($f === null || !is_file($f)) {
            return 0;
        }
        return (int)@file_get_contents($f);
    }

    /** 世代を 1 つ進めて、新しい世代を返す */
    private static function bumpGeneration(int $id): int
    {
        $f = self::generationFile($id);
        if ($f === null) {
            return 0;
        }
        $h = @fopen($f, 'c+');
        if ($h === false) {
            throw new \RuntimeException('cannot update the session generation');
        }
        flock($h, LOCK_EX);
        $g = (int)stream_get_contents($h) + 1;
        ftruncate($h, 0);
        rewind($h);
        fwrite($h, (string)$g);
        fflush($h);
        flock($h, LOCK_UN);
        fclose($h);
        return $g;
    }

    public static function logout(): void
    {
        Session::destroy();
    }

    // ---- 試行回数の制限

    private static function file(string $key): ?string
    {
        if (self::$dir === null) {
            return null;
        }
        if (!is_dir(self::$dir)) {
            @mkdir(self::$dir, 0770, true);
            @file_put_contents(self::$dir . '/.htaccess', "Require all denied\n");
        }
        return self::$dir . '/' . hash('sha256', 'sitepress-auth:' . $key) . '.json';
    }

    /** @return list<int> 窓の中の失敗の時刻 */
    private static function failures(string $key): array
    {
        $f = self::file($key);
        if ($f === null || !is_file($f)) {
            return [];
        }
        $list = json_decode((string)@file_get_contents($f), true);
        $now = time();
        return is_array($list) ? array_values(array_filter($list, static fn($t) => is_int($t) && $now - $t < self::WINDOW)) : [];
    }

    private static function locked(string $key): int
    {
        $list = self::failures($key);
        if (count($list) < self::MAX_FAILURES) {
            return 0;
        }
        return max(1, self::WINDOW - (time() - $list[count($list) - self::MAX_FAILURES]));
    }

    private static function fail(string $key): void
    {
        $f = self::file($key);
        if ($f === null) {
            return;
        }
        $list = self::failures($key);
        $list[] = time();
        @file_put_contents($f, json_encode(array_slice($list, -20)), LOCK_EX);
    }

    private static function clear(string $key): void
    {
        $f = self::file($key);
        if ($f !== null && is_file($f)) {
            @unlink($f);
        }
    }
}
