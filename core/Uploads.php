<?php
/**
 * 画像のアップロード(#24)。管理画面だけで使う PHP のセル(TS からは uploads)。
 *
 * - 受け付けるのは JPEG・PNG・GIF・WebP だけ。種類はファイル名や送られてきた種類ではなく、ファイルの中身で判定する(finfo と getimagesize の両方)。
 * - 上限: 1 ファイル 5MB(サーバーの upload_max_filesize の方が小さければそちら)、縦横それぞれ 8000px。
 * - 保存先は public_html/assets/uploads/<年>/<月>/<ランダムな 16 桁>.<拡張子>。元のファイル名は使わない(上書き・パスの細工・推測を防ぐ)。
 * - JPEG と PNG は、位置情報などのメタデータ(Exif・XMP・IPTC・コメント・PNG の文字のチャンク)を取り除いて保存する。
 *   GD が無い環境のため作り直しはしない(WebP・GIF のメタデータはそのまま)。
 * - アップロード先の .htaccess は、決まった形の名前の画像のほかを拒否し、PHP も動かさない。
 */
declare(strict_types=1);

namespace Sitepress;

final class Uploads
{
    public const MAX_BYTES = 5 * 1024 * 1024;
    public const MAX_SIDE = 8000;
    /** MIME → 拡張子 */
    private const TYPES = ['image/jpeg' => 'jpg', 'image/png' => 'png', 'image/gif' => 'gif', 'image/webp' => 'webp'];
    private const NAME = '#^(\d{4})/(\d{2})/([0-9a-f]{16})\.(jpg|png|gif|webp)$#';
    private const HTACCESS = <<<'TXT'
        # sitepress のアップロード先(#24)。決まった形の名前の画像だけを出す。PHP やほかのファイルは動かさない・出さない
        Options -Indexes -ExecCGI
        <IfModule mod_php.c>
            php_flag engine off
        </IfModule>
        <IfModule mod_php7.c>
            php_flag engine off
        </IfModule>
        Require all denied
        <FilesMatch "^[0-9a-f]{16}\.(jpg|png|gif|webp)$">
            Require all granted
        </FilesMatch>
        <IfModule mod_headers.c>
            Header set X-Content-Type-Options nosniff
            Header set Content-Security-Policy "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'"
        </IfModule>
        TXT;

    /** @param string $dir 保存先のディレクトリ(public_html/assets/uploads) @param string $url その URL(/assets/uploads) */
    public function __construct(private string $dir, private string $url)
    {
    }

    /** サーバーの設定も含めた 1 ファイルの上限(バイト) */
    public static function limit(): int
    {
        $ini = static function (string $k): int {
            $v = trim((string)ini_get($k));
            if ($v === '') {
                return PHP_INT_MAX;
            }
            $n = (int)$v;
            return match (strtolower(substr($v, -1))) { 'g' => $n << 30, 'm' => $n << 20, 'k' => $n << 10, default => $n };
        };
        return max(0, min(self::MAX_BYTES, $ini('upload_max_filesize'), $ini('post_max_size')));
    }

    /**
     * フォームの項目 $field で送られた画像を保存する。
     * @return array{url:string,name:string,type:string,width:int,height:int,size:int}|string|null 保存したもの、エラーの文、送られていなければ null
     */
    public function saveFromRequest(string $field): array|string|null
    {
        $f = $_FILES[$field] ?? null;
        if (!is_array($f) || is_array($f['error'] ?? null)) {
            return null;
        }
        $err = (int)($f['error'] ?? UPLOAD_ERR_NO_FILE);
        if ($err === UPLOAD_ERR_NO_FILE) {
            return null;
        }
        if ($err === UPLOAD_ERR_INI_SIZE || $err === UPLOAD_ERR_FORM_SIZE) {
            return 'The file is too large (up to ' . self::mb(self::limit()) . ')';
        }
        if ($err !== UPLOAD_ERR_OK) {
            return 'The upload failed. Please try again';
        }
        $tmp = (string)($f['tmp_name'] ?? '');
        if ($tmp === '' || !is_uploaded_file($tmp)) {
            return 'The upload failed. Please try again';
        }
        return $this->saveFile($tmp);
    }

    /**
     * base64 の文字列で送られた画像を保存する(AI の入口から)。検査は saveFile と同じ。
     * @return array{url:string,name:string,type:string,width:int,height:int,size:int}|string
     */
    public function saveBase64(string $b64): array|string
    {
        // data:image/png;base64,... の形も受ける
        if (preg_match('#^data:[a-z/+.-]+;base64,#i', $b64, $m)) {
            $b64 = substr($b64, strlen($m[0]));
        }
        if (strlen($b64) > intdiv(self::limit() * 4, 3) + 16) {
            return 'The file is too large (up to ' . self::mb(self::limit()) . ')';
        }
        $data = base64_decode(preg_replace('/\s+/', '', $b64) ?? '', true);
        if ($data === false || $data === '') {
            return 'The data is not valid base64';
        }
        $tmp = tempnam(sys_get_temp_dir(), 'sp-up-');
        if ($tmp === false || file_put_contents($tmp, $data) !== strlen($data)) {
            return 'The upload failed. Please try again';
        }
        try {
            return $this->saveFile($tmp);
        } finally {
            @unlink($tmp);
        }
    }

    /**
     * ファイルを検査して保存する(テストからも呼ぶ)。
     * @return array{url:string,name:string,type:string,width:int,height:int,size:int}|string
     */
    public function saveFile(string $tmp): array|string
    {
        $size = (int)@filesize($tmp);
        if ($size <= 0) {
            return 'The file is empty';
        }
        if ($size > self::limit()) {
            return 'The file is too large (up to ' . self::mb(self::limit()) . ')';
        }
        $mime = (string)(new \finfo(FILEINFO_MIME_TYPE))->file($tmp);
        $info = @getimagesize($tmp);
        if (!isset(self::TYPES[$mime]) || !is_array($info) || ($info['mime'] ?? '') !== $mime) {
            return 'Only JPEG, PNG, GIF and WebP images can be uploaded';
        }
        [$w, $h] = [(int)$info[0], (int)$info[1]];
        if ($w < 1 || $h < 1 || $w > self::MAX_SIDE || $h > self::MAX_SIDE) {
            return 'The image must be at most ' . self::MAX_SIDE . ' × ' . self::MAX_SIDE . ' pixels';
        }
        $data = (string)file_get_contents($tmp);
        if ($mime === 'image/jpeg') {
            $data = self::stripJpeg($data) ?? $data;
        } elseif ($mime === 'image/png') {
            $data = self::stripPng($data) ?? $data;
        }
        $sub = date('Y/m');
        $dir = $this->dir . '/' . $sub;
        $this->prepare();
        if (!is_dir($dir) && !@mkdir($dir, 0775, true) && !is_dir($dir)) {
            return 'The upload folder cannot be written';
        }
        $ext = self::TYPES[$mime];
        do {
            $name = bin2hex(random_bytes(8)) . '.' . $ext;
        } while (is_file($dir . '/' . $name));
        if (@file_put_contents($dir . '/' . $name, $data, LOCK_EX) !== strlen($data)) {
            return 'The upload folder cannot be written';
        }
        return ['url' => $this->url . '/' . $sub . '/' . $name, 'name' => $sub . '/' . $name, 'type' => $mime, 'width' => $w, 'height' => $h, 'size' => strlen($data)];
    }

    /** @return list<array{url:string,name:string,type:string,width:int,height:int,size:int,time:int}> 新しい順 */
    public function list(int $limit = 500): array
    {
        $out = [];
        foreach (glob($this->dir . '/[0-9][0-9][0-9][0-9]/[0-9][0-9]/*') ?: [] as $file) {
            $name = substr($file, strlen($this->dir) + 1);
            if (!preg_match(self::NAME, $name, $m)) {
                continue;
            }
            $info = @getimagesize($file);
            $out[] = [
                'url' => $this->url . '/' . $name, 'name' => $name, 'type' => is_array($info) ? (string)$info['mime'] : '',
                'width' => is_array($info) ? (int)$info[0] : 0, 'height' => is_array($info) ? (int)$info[1] : 0,
                'size' => (int)filesize($file), 'time' => (int)filemtime($file),
            ];
        }
        usort($out, static fn($a, $b) => [$b['time'], $b['name']] <=> [$a['time'], $a['name']]);
        return array_slice($out, 0, $limit);
    }

    /** 名前('2026/12/0123456789abcdef.jpg')のファイルを消す。決まった形の名前のほかは消さない */
    public function delete(string $name): bool
    {
        if (!preg_match(self::NAME, $name)) {
            return false;
        }
        $file = $this->dir . '/' . $name;
        if (!is_file($file) || !@unlink($file)) {
            return false;
        }
        // 空になった月・年のディレクトリは消す(中身があれば失敗するだけ)
        @rmdir(dirname($file));
        @rmdir(dirname($file, 2));
        return true;
    }

    /** アップロード先と .htaccess を用意する */
    private function prepare(): void
    {
        if (!is_dir($this->dir)) {
            @mkdir($this->dir, 0775, true);
        }
        $ht = $this->dir . '/.htaccess';
        $want = self::HTACCESS . "\n";
        if (!is_file($ht) || file_get_contents($ht) !== $want) {
            @file_put_contents($ht, $want, LOCK_EX);
        }
    }

    private static function mb(int $bytes): string
    {
        return rtrim(rtrim(number_format($bytes / 1048576, 1), '0'), '.') . 'MB';
    }

    /** JPEG の APP1〜APP15(APP2 の ICC と APP14 の Adobe は残す)とコメントを取り除く。形がおかしければ null */
    public static function stripJpeg(string $d): ?string
    {
        if (substr($d, 0, 2) !== "\xFF\xD8") {
            return null;
        }
        $out = "\xFF\xD8";
        $i = 2;
        $n = strlen($d);
        while ($i + 4 <= $n) {
            if ($d[$i] !== "\xFF") {
                return null;
            }
            $marker = ord($d[$i + 1]);
            if ($marker === 0xFF) {
                $i++;
                continue;
            }
            if ($marker === 0xDA) {
                return $out . substr($d, $i); // 画像のデータ(SOS)から後ろはそのまま
            }
            $len = (ord($d[$i + 2]) << 8) | ord($d[$i + 3]);
            if ($len < 2 || $i + 2 + $len > $n) {
                return null;
            }
            $seg = substr($d, $i, 2 + $len);
            $drop = ($marker >= 0xE1 && $marker <= 0xEF && $marker !== 0xE2 && $marker !== 0xEE) || $marker === 0xFE;
            if (!$drop) {
                $out .= $seg;
            }
            $i += 2 + $len;
        }
        return null;
    }

    /** PNG の文字のチャンク(tEXt・zTXt・iTXt)・eXIf・時刻(tIME)を取り除く。形がおかしければ null */
    public static function stripPng(string $d): ?string
    {
        if (substr($d, 0, 8) !== "\x89PNG\r\n\x1a\n") {
            return null;
        }
        $out = substr($d, 0, 8);
        $i = 8;
        $n = strlen($d);
        while ($i + 12 <= $n) {
            $len = unpack('N', substr($d, $i, 4))[1];
            if ($len > $n - $i - 12) {
                return null;
            }
            $type = substr($d, $i + 4, 4);
            $chunk = substr($d, $i, 12 + $len);
            if (!in_array($type, ['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME'], true)) {
                $out .= $chunk;
            }
            $i += 12 + $len;
            if ($type === 'IEND') {
                return $out;
            }
        }
        return null;
    }
}
