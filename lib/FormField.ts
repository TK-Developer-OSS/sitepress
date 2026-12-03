/**
 * フォームの項目: 検証・正規化・描画。
 *
 * - 描画は html`...` で行う。値・ラベル・属性はすべて自動でエスケープされる。
 * - 正規化は前後の空白を取る程度にとどめる。HTML のエスケープは出すとき(html タグ)の仕事なので、ここではしない。
 */
import { html, type SafeHtml } from 'sitepress'

export type FieldValue = string | boolean

export type ValidationRule =
  | { type: 'required'; message?: string }
  | { type: 'minLength'; value: number; message?: string }
  | { type: 'maxLength'; value: number; message?: string }
  | { type: 'pattern'; value: RegExp; message?: string }
  | { type: 'email'; message?: string }
  | { type: 'integer'; min?: number; max?: number; message?: string }
  | { type: 'custom'; validator: (value: FieldValue) => boolean; message: string }

export interface FieldConfig {
  name: string
  label: string
  type?: 'text' | 'email' | 'password' | 'number' | 'select' | 'textarea' | 'checkbox' | 'radio' | 'hidden'
  required?: boolean
  placeholder?: string
  defaultValue?: FieldValue
  options?: { value: string; label: string }[]
  rules?: ValidationRule[]
  attributes?: Record<string, string>
  hint?: string
}

const NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/
const ATTR = /^[a-z][a-z0-9-]{0,31}$/
// イベント属性(onclick など)と style はフォームの設定から付けさせない
const FORBIDDEN_ATTR = /^(on|style$|src$|href$|action$|formaction$)/

/** 文字数は Node と同じ UTF-16 の長さではなく、見た目の文字数(コードポイント)で数える。 */
const charLength = (s: string): number => Array.from(s).length

function check(v: FieldValue, r: ValidationRule): string | null {
  if (r.type === 'required') {
    return v === '' || v === false ? r.message ?? '入力してください' : null
  }
  if (typeof v !== 'string' || v === '') return null
  switch (r.type) {
    case 'minLength':
      return charLength(v) < r.value ? r.message ?? `${r.value}文字以上で入力してください` : null
    case 'maxLength':
      return charLength(v) > r.value ? r.message ?? `${r.value}文字以内で入力してください` : null
    case 'pattern':
      return r.value.test(v) ? null : r.message ?? '形式が正しくありません'
    case 'email':
      return /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(v) && v.length <= 254 ? null : r.message ?? 'メールアドレスの形式で入力してください'
    case 'integer': {
      if (!/^-?\d{1,15}$/.test(v)) return r.message ?? '整数で入力してください'
      const n = Number(v)
      if (r.min !== undefined && n < r.min) return r.message ?? `${r.min}以上で入力してください`
      if (r.max !== undefined && n > r.max) return r.message ?? `${r.max}以下で入力してください`
      return null
    }
    case 'custom':
      return r.validator(v) ? null : r.message
  }
  return null
}

export abstract class FormField {
  protected config: FieldConfig
  protected value: FieldValue
  protected errors: string[] = []

  constructor(config: FieldConfig) {
    if (!NAME.test(config.name)) throw new Error(`invalid field name: ${config.name}`)
    for (const k of Object.keys(config.attributes ?? {})) {
      if (!ATTR.test(k) || FORBIDDEN_ATTR.test(k)) throw new Error(`attribute not allowed: ${k}`)
    }
    const rules = [...(config.rules ?? [])]
    if (config.required && !rules.some(r => r.type === 'required')) rules.unshift({ type: 'required' })
    this.config = { type: 'text', required: false, ...config, rules }
    this.value = config.defaultValue ?? ''
  }

  get name(): string { return this.config.name }
  get label(): string { return this.config.label }

  /** 送られてきた値を受け取る。前後の空白を取り、改行を \n にそろえる。 */
  setValue(v: unknown): this {
    this.value = typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim() : ''
    return this
  }

  getValue(): FieldValue { return this.value }

  validate(): boolean {
    this.errors = []
    for (const r of this.config.rules ?? []) {
      const e = check(this.value, r)
      if (e !== null) this.errors.push(e)
    }
    return this.errors.length === 0
  }

  addError(message: string): this { this.errors.push(message); return this }
  getErrors(): string[] { return [...this.errors] }
  hasError(): boolean { return this.errors.length > 0 }

  abstract render(): SafeHtml

  protected id(): string { return `f-${this.config.name}` }

  /** 入力欄に付ける属性の値(html タグの中で引用符つきで使う)。 */
  protected extraAttrs(): SafeHtml[] {
    const out: SafeHtml[] = []
    if (this.config.placeholder) out.push(html` placeholder="${this.config.placeholder}"`)
    if (this.config.required) out.push(html` required`)
    if (this.hasError()) out.push(html` aria-invalid="true" aria-describedby="${this.id()}-err"`)
    for (const [k, v] of Object.entries(this.config.attributes ?? {})) {
      // 名前は constructor で検査済み。値はエスケープされる
      out.push(html` ${k}="${v}"`)
    }
    return out
  }

  protected labelHtml(): SafeHtml {
    return html`<label for="${this.id()}" class="form-label">${this.config.label}${this.config.required ? html`<span class="required" aria-hidden="true">*</span>` : ''}</label>`
  }

  protected errorsHtml(): SafeHtml {
    if (!this.hasError()) return html``
    return html`<div class="form-errors" id="${this.id()}-err">${this.errors.map(e => html`<span class="error">${e}</span>`)}</div>`
  }

  protected hintHtml(): SafeHtml {
    return this.config.hint ? html`<div class="form-hint">${this.config.hint}</div>` : html``
  }

  protected wrap(control: SafeHtml): SafeHtml {
    return html`<div class="form-group${this.hasError() ? ' has-error' : ''}">${this.labelHtml()}${control}${this.hintHtml()}${this.errorsHtml()}</div>`
  }
}

export class TextField extends FormField {
  protected inputType(): string { return 'text' }
  render(): SafeHtml {
    return this.wrap(html`<input type="${this.inputType()}" name="${this.name}" id="${this.id()}" value="${this.value}"${this.extraAttrs()}>`)
  }
}

export class EmailField extends TextField {
  constructor(config: FieldConfig) { super({ ...config, type: 'email', rules: [{ type: 'email' }, ...(config.rules ?? [])] }) }
  protected inputType(): string { return 'email' }
  setValue(v: unknown): this { super.setValue(v); this.value = String(this.value).toLowerCase(); return this }
}

export class PasswordField extends TextField {
  constructor(config: FieldConfig) {
    super({ hint: '8文字以上', ...config, type: 'password', rules: [{ type: 'minLength', value: 8, message: 'パスワードは8文字以上で入力してください' }, ...(config.rules ?? [])] })
  }
  protected inputType(): string { return 'password' }
  /** パスワードは前後の空白も含めてそのまま受け取る。 */
  setValue(v: unknown): this { this.value = typeof v === 'string' ? v : ''; return this }
  /** 入力し直してもらうため、パスワードは画面に書き戻さない。 */
  render(): SafeHtml {
    return this.wrap(html`<input type="password" name="${this.name}" id="${this.id()}" value="" autocomplete="new-password"${this.extraAttrs()}>`)
  }
}

export class NumberField extends TextField {
  constructor(config: FieldConfig) { super({ ...config, type: 'number', rules: [{ type: 'integer' }, ...(config.rules ?? [])] }) }
  protected inputType(): string { return 'number' }
}

export class TextareaField extends FormField {
  render(): SafeHtml {
    return this.wrap(html`<textarea name="${this.name}" id="${this.id()}" rows="5"${this.extraAttrs()}>${this.value}</textarea>`)
  }
}

/** 選択肢のある項目。送られてきた値が選択肢に無ければ空として扱う(改ざん対策)。 */
abstract class ChoiceField extends FormField {
  constructor(config: FieldConfig) {
    if (!config.options?.length) throw new Error(`${config.type} field requires options`)
    super(config)
  }
  protected options(): { value: string; label: string }[] { return this.config.options ?? [] }
  setValue(v: unknown): this {
    this.value = typeof v === 'string' && this.options().some(o => o.value === v) ? v : ''
    return this
  }
}

export class SelectField extends ChoiceField {
  render(): SafeHtml {
    const opts = this.options().map(o => html`<option value="${o.value}"${this.value === o.value ? html` selected` : ''}>${o.label}</option>`)
    return this.wrap(html`<select name="${this.name}" id="${this.id()}"${this.extraAttrs()}><option value="">選択してください</option>${opts}</select>`)
  }
}

export class RadioField extends ChoiceField {
  render(): SafeHtml {
    const items = this.options().map((o, i) => html`<label class="radio-option"><input type="radio" name="${this.name}" id="${this.id()}-${i}" value="${o.value}"${this.value === o.value ? html` checked` : ''}${this.config.required ? html` required` : ''}> <span>${o.label}</span></label>`)
    return html`<div class="form-group${this.hasError() ? ' has-error' : ''}" role="radiogroup" aria-labelledby="${this.id()}-label"><span class="form-label" id="${this.id()}-label">${this.label}${this.config.required ? html`<span class="required" aria-hidden="true">*</span>` : ''}</span>${items}${this.errorsHtml()}</div>`
  }
}

export class CheckboxField extends FormField {
  constructor(config: FieldConfig) { super({ ...config, type: 'checkbox', defaultValue: config.defaultValue ?? false }) }
  setValue(v: unknown): this { this.value = v === '1'; return this }
  render(): SafeHtml {
    return html`<div class="form-group form-checkbox${this.hasError() ? ' has-error' : ''}"><label><input type="checkbox" name="${this.name}" id="${this.id()}" value="1"${this.value === true ? html` checked` : ''}${this.extraAttrs()}> <span>${this.label}</span></label>${this.errorsHtml()}</div>`
  }
}

export class HiddenField extends FormField {
  render(): SafeHtml { return html`<input type="hidden" name="${this.name}" value="${this.value}">` }
}

export function createField(config: FieldConfig): FormField {
  switch (config.type) {
    case 'email': return new EmailField(config)
    case 'password': return new PasswordField(config)
    case 'number': return new NumberField(config)
    case 'select': return new SelectField(config)
    case 'textarea': return new TextareaField(config)
    case 'checkbox': return new CheckboxField(config)
    case 'radio': return new RadioField(config)
    case 'hidden': return new HiddenField(config)
    default: return new TextField(config)
  }
}
