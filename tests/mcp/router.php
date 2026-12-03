<?php
/**
 * テスト用のハーネス(tests/mcp/harness.php)が PHP の組み込みサーバーに渡すルーター。.htaccess と同じ振り分け:
 * 実在するファイル(画像など)はそのまま返し、それ以外はすべて sitepress/index.php へ。
 */
$file = $_SERVER['DOCUMENT_ROOT'] . parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
if (is_file($file) && !str_ends_with($file, '.php')) {
    return false;
}
require $_SERVER['DOCUMENT_ROOT'] . '/sitepress/index.php';
