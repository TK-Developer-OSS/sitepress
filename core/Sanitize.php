<?php
/**
 * HTML の許可リスト方式のサニタイズ。
 *
 * 解析は PHP の DOM に任せ、出力は DOM の書き出しを使わずに許可したものだけを組み立て直す
 * (解析と書き出しの解釈のずれから攻撃が通る mXSS を避けるため)。
 * - 許可したタグ・属性だけを残す。属性値と文字はすべてエスケープし直す。
 * - script・style などは中身ごと消す。それ以外の許可していないタグは、タグだけ外して中身を残す。
 * - URL は http・https・mailto・tel と、サイト内の相対パスだけ。
 * - <sp-slot name="x"></sp-slot> は、呼び出し側が渡した安全な HTML(コードで作ったフォームなど)に置き換える。渡されていなければ消す。
 *
 * TODO(#32): PHP 8.4 では Dom\HTMLDocument(HTML5 の解析器)に切り替える。
 */
declare(strict_types=1);

namespace Sitepress;

final class Sanitize
{
    /** @var array<string,list<string>> タグ → 許可する属性 */
    private const TAGS = [
        'p' => [], 'br' => [], 'hr' => [], 'div' => [], 'span' => [],
        'strong' => [], 'b' => [], 'em' => [], 'i' => [], 'u' => [], 's' => [], 'del' => [], 'ins' => [],
        'sub' => [], 'sup' => [], 'small' => [], 'mark' => [], 'code' => [], 'pre' => [], 'kbd' => [],
        'blockquote' => ['cite'], 'q' => ['cite'], 'cite' => [],
        'h2' => [], 'h3' => [], 'h4' => [], 'h5' => [], 'h6' => [],
        'ul' => [], 'ol' => ['start', 'reversed'], 'li' => [], 'dl' => [], 'dt' => [], 'dd' => [],
        'a' => ['href', 'title', 'target', 'rel'],
        'img' => ['src', 'alt', 'width', 'height', 'title', 'loading'],
        'figure' => [], 'figcaption' => [],
        'table' => [], 'caption' => [], 'thead' => [], 'tbody' => [], 'tfoot' => [], 'tr' => [],
        'th' => ['colspan', 'rowspan', 'scope'], 'td' => ['colspan', 'rowspan'],
    ];
    private const VOID = ['br' => true, 'hr' => true, 'img' => true];
    /** 中身ごと消すタグ */
    private const DROP = [
        'script' => true, 'style' => true, 'iframe' => true, 'frame' => true, 'frameset' => true, 'object' => true,
        'embed' => true, 'applet' => true, 'template' => true, 'noscript' => true, 'noembed' => true, 'noframes' => true,
        'svg' => true, 'math' => true, 'form' => true, 'input' => true, 'textarea' => true, 'select' => true,
        'button' => true, 'option' => true, 'title' => true, 'head' => true, 'meta' => true, 'link' => true,
        'base' => true, 'xmp' => true, 'plaintext' => true, 'listing' => true,
    ];
    private const MAX_DEPTH = 64;
    public const MAX_INPUT = 2_000_000;

    /** @var array<string,string> 差し込む安全な HTML(html() の呼び出しの間だけ) */
    private static array $slots = [];

    /** @param array<string,string> $slots <sp-slot name="x"> に入れる安全な HTML */
    public static function html(string $in, array $slots = []): string
    {
        $prevSlots = self::$slots;
        self::$slots = $slots;
        try {
            return self::parse($in);
        } finally {
            self::$slots = $prevSlots;
        }
    }

    private static function parse(string $in): string
    {
        if (trim($in) === '') {
            return '';
        }
        if (strlen($in) > self::MAX_INPUT) {
            throw new \LengthException('html is too long');
        }
        $in = mb_scrub($in, 'UTF-8');
        $doc = new \DOMDocument('1.0', 'UTF-8');
        $prev = libxml_use_internal_errors(true);
        $doc->loadHTML(
            '<?xml encoding="UTF-8"?><!DOCTYPE html><html><body><div id="sitepress-root">' . $in . '</div></body></html>',
            LIBXML_NONET | LIBXML_COMPACT | LIBXML_HTML_NODEFDTD
        );
        libxml_clear_errors();
        libxml_use_internal_errors($prev);
        $root = $doc->getElementById('sitepress-root');
        if ($root === null) {
            return '';
        }
        return trim(self::children($root, 0));
    }

    /** サニタイズ済みの HTML から、検索用の文字だけを取り出す。 */
    public static function text(string $safeHtml): string
    {
        $t = preg_replace('#<(br|/p|/div|/li|/h[2-6]|/tr|/blockquote|/pre)\b[^>]*>#i', "$0\n", $safeHtml) ?? '';
        $t = html_entity_decode(strip_tags($t), ENT_QUOTES | ENT_HTML5, 'UTF-8');
        return trim(preg_replace('/[ \t\x{3000}]+/u', ' ', preg_replace('/\s*\n\s*/', "\n", $t) ?? '') ?? '');
    }

    public static function url(string $u, bool $image = false): ?string
    {
        // 制御文字と空白を除いてから判定する(java\tscript: のような回避を防ぐ)
        $u = trim(preg_replace('/[\x00-\x20\x7F]+/', '', $u) ?? '');
        if ($u === '' || strlen($u) > 2048) {
            return null;
        }
        if (preg_match('/^([a-zA-Z][a-zA-Z0-9+.\-]*):/', $u, $m)) {
            $scheme = strtolower($m[1]);
            $ok = $image ? ['http', 'https'] : ['http', 'https', 'mailto', 'tel'];
            return in_array($scheme, $ok, true) ? $u : null;
        }
        if (str_starts_with($u, '//') || str_starts_with($u, '\\') || str_contains($u, '\\')) {
            return null; // スキーム省略の外部 URL とバックスラッシュは拒否
        }
        return $u;
    }

    private static function children(\DOMNode $n, int $depth): string
    {
        $out = '';
        foreach ($n->childNodes as $c) {
            $out .= self::node($c, $depth);
        }
        return $out;
    }

    private static function node(\DOMNode $n, int $depth): string
    {
        if ($n instanceof \DOMText) {
            return htmlspecialchars($n->data, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        }
        if (!$n instanceof \DOMElement) {
            return ''; // コメント・処理命令など
        }
        $tag = strtolower($n->tagName);
        if ($tag === 'sp-slot') {
            return self::$slots[$n->getAttribute('name')] ?? '';
        }
        if (isset(self::DROP[$tag])) {
            return '';
        }
        if ($depth >= self::MAX_DEPTH) {
            return htmlspecialchars($n->textContent, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        }
        if (!isset(self::TAGS[$tag])) {
            return self::children($n, $depth + 1); // タグだけ外す
        }
        $attrs = '';
        $isBlank = false;
        // class はどのタグにも残す(見た目の指定。JS は動かない。WordPress の本文と同じ)
        foreach ([...self::TAGS[$tag], 'class'] as $name) {
            if (!$n->hasAttribute($name)) {
                continue;
            }
            $v = $n->getAttribute($name);
            switch ($name) {
                case 'class':
                    $v = preg_replace('/[^A-Za-z0-9_\-:\/\[\]\.\s&%#()=,!]+/', '', $v) ?? '';
                    $v = trim(preg_replace('/\s+/', ' ', $v) ?? '');
                    $v = $v === '' || strlen($v) > 1000 ? null : $v;
                    break;
                case 'href':
                case 'cite':
                    $v = self::url($v);
                    break;
                case 'src':
                    $v = self::url($v, true);
                    break;
                case 'width': case 'height': case 'colspan': case 'rowspan': case 'start':
                    $v = preg_match('/^[0-9]{1,4}$/', $v) ? $v : null;
                    break;
                case 'target':
                    $isBlank = $v === '_blank';
                    $v = $isBlank ? '_blank' : null;
                    break;
                case 'rel':
                    $v = null; // 下でまとめて付ける
                    break;
                case 'loading':
                    $v = in_array($v, ['lazy', 'eager'], true) ? $v : null;
                    break;
                case 'scope':
                    $v = in_array($v, ['row', 'col', 'rowgroup', 'colgroup'], true) ? $v : null;
                    break;
                case 'reversed':
                    $v = '';
                    break;
                default:
                    $v = mb_substr($v, 0, 500);
            }
            if ($v === null) {
                continue;
            }
            $attrs .= ' ' . $name . ($v === '' && $name === 'reversed' ? '' : '="' . htmlspecialchars($v, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '"');
        }
        if ($tag === 'a' && $isBlank) {
            $attrs .= ' rel="noopener noreferrer"';
        }
        if (isset(self::VOID[$tag])) {
            return "<{$tag}{$attrs}>";
        }
        return "<{$tag}{$attrs}>" . self::children($n, $depth + 1) . "</{$tag}>";
    }
}
