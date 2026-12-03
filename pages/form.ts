// /form 会員登録フォーム(POST・CSRF・セッションの動作確認)
// 保存先の DB はまだ無いので、成功したらメッセージをセッションに入れて 303 で戻るところまで。
import { request, redirect, session, html } from 'sitepress'
import { createMemberForm } from '../lib/FormContainer.ts'

export const template = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>会員登録</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 36rem; margin: 2rem auto; padding: 0 1rem; color: #222; }
  .form-group { margin: 0 0 1rem; display: flex; flex-direction: column; gap: .25rem; }
  .form-label { font-weight: 600; }
  .required { color: #c00; margin-left: .2em; }
  input[type=text], input[type=email], input[type=password], input[type=number], select, textarea { font: inherit; padding: .4rem .5rem; border: 1px solid #999; border-radius: 4px; }
  .has-error input, .has-error select, .has-error textarea { border-color: #c00; }
  .form-errors .error { color: #c00; font-size: .9rem; display: block; }
  .form-hint { color: #666; font-size: .85rem; }
  .form-summary { background: #fee; border: 1px solid #c00; padding: .5rem; }
  .notice { background: #efe; border: 1px solid #393; padding: .5rem; }
  .radio-option { margin-right: 1rem; }
  button { font: inherit; padding: .5rem 1.5rem; }
</style>
</head>
<body>
<h1>会員登録</h1>
{{notice}}
{{form}}
</body>
</html>`

export function setup() {
  const form = createMemberForm()
  if (request.method === 'POST') {
    if (form.fill(request.body).validate()) {
      const { username } = form.getValues()
      session.set('form.done', String(username))
      redirect('/form', 303)
    }
  }
  const done = session.pull('form.done')
  return {
    notice: done === undefined ? '' : html`<p class="notice" role="status">${done} さんの登録を受け付けました(テスト版のため保存はしていません)。</p>`,
    form: form.render(),
  }
}
