/**
 * フォーム: 項目をまとめて受け取り・検証・描画する。
 *
 * 使い方(サーバー側だけで完結する。POST → 検証 → 成功なら 303 でリダイレクト):
 *   const form = createMemberForm()
 *   if (request.method === 'POST' && form.fill(request.body).validate()) { ...保存...; redirect('/done', 303) }
 *   return { form: form.render() }
 *
 * CSRF トークンは render() が自動で入れ、照合は入口(index.php)がすべての POST で行う。
 */
import { html, HTML, type SafeHtml } from 'sitepress'
import { FormField, type FieldConfig, type FieldValue, createField } from './FormField.ts'

export interface FormConfig {
  /** 送信先。サイト内のパスだけ。省略時は同じページ。 */
  action?: string
  submitLabel?: string
}

/** 項目をまたぐ検証。エラーがあれば { 項目名: メッセージ } を返す。 */
export type FormRule = (values: Record<string, FieldValue>) => Record<string, string> | null

export class FormContainer {
  private fields = new Map<string, FormField>()
  private rules: FormRule[] = []
  private config: FormConfig

  constructor(config: FormConfig = {}) {
    if (config.action !== undefined && !/^\/(?![\/\\])[A-Za-z0-9_\-\/?=&%.]*$/.test(config.action)) {
      throw new Error(`form action must be a path inside this site: ${config.action}`)
    }
    this.config = { submitLabel: '送信', ...config }
  }

  addField(config: FieldConfig): this {
    if (this.fields.has(config.name)) throw new Error(`duplicate field: ${config.name}`)
    this.fields.set(config.name, createField(config))
    return this
  }

  addFields(configs: FieldConfig[]): this {
    for (const c of configs) this.addField(c)
    return this
  }

  addRule(rule: FormRule): this {
    this.rules.push(rule)
    return this
  }

  getField(name: string): FormField | undefined { return this.fields.get(name) }

  /** 送られてきた値(request.body)を受け取る。フォームに無い名前は無視する。 */
  fill(body: Readonly<Record<string, unknown>>): this {
    for (const [name, f] of this.fields) f.setValue(body[name])
    return this
  }

  validate(): boolean {
    let ok = true
    for (const f of this.fields.values()) if (!f.validate()) ok = false
    if (!ok) return false
    const values = this.getValues()
    for (const rule of this.rules) {
      const errs = rule(values)
      if (!errs) continue
      for (const [name, message] of Object.entries(errs)) {
        this.fields.get(name)?.addError(message)
        ok = false
      }
    }
    return ok
  }

  getValues(): Record<string, FieldValue> {
    const d: Record<string, FieldValue> = {}
    for (const [name, f] of this.fields) d[name] = f.getValue()
    return d
  }

  getErrors(): Record<string, string[]> {
    const e: Record<string, string[]> = {}
    for (const [name, f] of this.fields) if (f.hasError()) e[name] = f.getErrors()
    return e
  }

  hasErrors(): boolean {
    for (const f of this.fields.values()) if (f.hasError()) return true
    return false
  }

  renderFields(): SafeHtml {
    return html`${Array.from(this.fields.values()).map(f => f.render())}`
  }

  render(): SafeHtml {
    const summary = this.hasErrors() ? html`<p class="form-summary" role="alert">入力内容を確認してください。</p>` : ''
    return html`<form method="post" action="${this.config.action ?? ''}" novalidate>${HTML.csrfField()}${summary}${this.renderFields()}<div class="form-actions"><button type="submit">${this.config.submitLabel}</button></div></form>`
  }
}

// ---- よく使うフォーム

export function createMemberForm(config: FormConfig = {}): FormContainer {
  return new FormContainer({ submitLabel: '登録する', ...config })
    .addFields([
      { name: 'username', label: 'ユーザー名', required: true, placeholder: '英数字3〜20文字', rules: [
        { type: 'minLength', value: 3 }, { type: 'maxLength', value: 20 },
        { type: 'pattern', value: /^[a-zA-Z0-9]+$/, message: '英数字のみ使用できます' },
      ] },
      { name: 'email', label: 'メールアドレス', type: 'email', required: true, placeholder: 'example@domain.com' },
      { name: 'password', label: 'パスワード', type: 'password', required: true, rules: [{ type: 'maxLength', value: 72 }] },
      { name: 'passwordConfirm', label: 'パスワード(確認)', type: 'password', required: true, hint: '同じパスワードをもう一度' },
      { name: 'age', label: '年齢', type: 'number', required: true, placeholder: '20', rules: [
        { type: 'integer', min: 13, max: 120, message: '13歳以上120歳以下で入力してください' },
      ] },
      { name: 'gender', label: '性別', type: 'radio', required: true, options: [
        { value: 'male', label: '男性' }, { value: 'female', label: '女性' }, { value: 'other', label: 'その他' },
      ] },
      { name: 'prefecture', label: '都道府県', type: 'select', required: true, options: [
        { value: 'tokyo', label: '東京都' }, { value: 'osaka', label: '大阪府' }, { value: 'kyoto', label: '京都府' },
        { value: 'hokkaido', label: '北海道' }, { value: 'fukuoka', label: '福岡県' },
      ] },
      { name: 'bio', label: '自己紹介', type: 'textarea', placeholder: '簡単な自己紹介', rules: [{ type: 'maxLength', value: 500 }] },
      { name: 'terms', label: '利用規約に同意する', type: 'checkbox', required: true, rules: [{ type: 'required', message: '同意が必要です' }] },
    ])
    .addRule(v => (v.password !== v.passwordConfirm ? { passwordConfirm: 'パスワードが一致しません' } : null))
}

export function createLoginForm(config: FormConfig = {}): FormContainer {
  return new FormContainer({ submitLabel: 'ログイン', ...config }).addFields([
    { name: 'login', label: 'ユーザー名またはメールアドレス', required: true, rules: [{ type: 'maxLength', value: 254 }] },
    { name: 'password', label: 'パスワード', type: 'password', required: true, hint: '' },
  ])
}

export function createContactForm(config: FormConfig = {}): FormContainer {
  return new FormContainer({ submitLabel: '送信する', ...config }).addFields([
    { name: 'name', label: 'お名前', required: true, placeholder: '山田 太郎', rules: [{ type: 'maxLength', value: 100 }] },
    { name: 'email', label: 'メールアドレス', type: 'email', required: true, placeholder: 'example@domain.com' },
    { name: 'subject', label: '件名', type: 'select', required: true, options: [
      { value: 'inquiry', label: 'お問い合わせ' }, { value: 'bug', label: '不具合報告' },
      { value: 'feature', label: '機能要望' }, { value: 'other', label: 'その他' },
    ] },
    { name: 'message', label: 'メッセージ', type: 'textarea', required: true, placeholder: '詳細をご記入ください', rules: [
      { type: 'minLength', value: 10 }, { type: 'maxLength', value: 2000 },
    ] },
  ])
}
