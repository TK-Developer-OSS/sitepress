// NodePHP の動作確認ページ(/nodephp-demo)。pages/ には置かない(入口が検証用の設定のときだけ開く)
// この TS は PHP の中で配列(ロジックチェーン)に変換され、LogicChain が実行する。
// 「次のページへ」は region('demo') の中身だけを取り替える(部分差し替え)。判定の部分は defer で後から流して出力する。
import { request, redirect } from 'sitepress'
import { html, defer, region } from 'nodephp:html'

const pad = (n: number): string => String(n).padStart(2, '0')

function formatDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

const flag = (b: boolean): string => (b ? 'TRUE' : 'FALSE')

/** 判定の部分(後から流して出力する) */
async function judge(a: number) {
  const now = new Date()
  const seconds = now.getSeconds()
  // 以前は PHP 側に手書きしていた式木。いまはこの式がそのまま Add / Mod / Equals / And のノードになる。
  const incrementedIsEven = (a + 1) % 2 === 0
  const secondsIsEven = seconds % 2 === 0
  await Promise.resolve()
  return html`
    <p>インクリメント後 (a + 1): <strong>${a + 1}</strong> (偶数判定: ${flag(incrementedIsEven)})</p>
    <p>現在の秒数: <strong>${seconds}</strong> (偶数判定: ${flag(secondsIsEven)})</p>
    <hr>
    <h2>AND判定結果 (インクリメント後偶数 AND 秒数偶数): <strong>${flag(incrementedIsEven && secondsIsEven)}</strong></h2>`
}

export async function render() {
  const raw = request.query.a
  if (raw === undefined || raw === '') {
    redirect('/nodephp-demo?a=0')
  }
  const parsed = parseInt(raw, 10)
  const a = Number.isSafeInteger(parsed) ? parsed : 0

  return html`<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>NodePHP デモ</title>
</head>
<body>
<div>
    <h1>NodePHP デモ</h1>
    <p>このページは TypeScript(demo/nodephp-demo.ts)を PHP の中で実行して表示しています。</p>
    ${region('demo', html`
    <p>サーバー生成時刻: <strong>${formatDate(new Date())}</strong></p>
    <p>入力パラメータ (?a): <strong>${a}</strong></p>
    ${defer(() => judge(a), html`<p>判定中…</p>`)}
    <hr>
    <p><a href="?a=${a + 1}" data-np-nav="demo">次のページへ (a = ${a + 1})</a></p>`)}
</div>
</body>
</html>`
}
