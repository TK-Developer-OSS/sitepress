<?php
// lib/clsx.ts と lib/cva.ts が、本家(clsx 2.1.1 / CVA 0.7.1 を Node で実行)と同じ結果を返すかを確かめる。
// 期待値 classnames.expected.txt は本家を Node で回して作ったもの。
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}
require __DIR__ . '/../nodephp/nodephp.php';

$expected = file(__DIR__ . '/classnames.expected.txt', FILE_IGNORE_NEW_LINES);
ob_start();
$engine = new NodePHP\Engine(dirname(__DIR__));
$engine->run(__DIR__ . '/classnames.ts');
$got = explode("\n", rtrim((string) ob_get_clean(), "\n"));

$ok = 0;
foreach ($expected as $i => $want) {
    $have = $got[$i] ?? '(なし)';
    if ($have === $want) {
        $ok++;
    } else {
        echo "NG  #{$i}: 期待 {$want} / 実際 {$have}\n";
    }
}
if (count($got) !== count($expected)) {
    echo 'NG  行数: 期待 ' . count($expected) . ' / 実際 ' . count($got) . "\n";
}
echo "classnames: {$ok} / " . count($expected) . "\n";
exit($ok === count($expected) && count($got) === count($expected) ? 0 : 1);
