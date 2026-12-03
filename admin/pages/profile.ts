// プロフィール(#20): 自分の表示名とパスワードを変える。パスワードを変えるときは今のパスワードが要る
import { html, request, redirect, auth, HTML } from 'sitepress'
import { db } from '../../lib/db/index.ts'
import { layout, adminUrl, flash, errorsList, fieldError, button } from '../lib/ui.ts'

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

export async function render() {
  const me = auth.user()!
  const user = (await db.users.get(me.id))!
  let errors: Record<string, string> = {}
  let name = user.display_name
  if (request.method === 'POST') {
    const b = request.body
    name = str(b.display_name)
    const res = await db.users.updateSelf({ display_name: name, current: str(b.current), password: str(b.password), confirm: str(b.confirm) })
    if (res.ok) {
      flash(str(b.password) !== '' ? 'Profile and password updated.' : 'Profile updated.')
      redirect(adminUrl('profile'), 303)
    }
    errors = res.errors
  }
  const isDefault = await db.users.usesDefaultPassword(me.id)
  const body = html`
${isDefault ? html`<div class="notice notice-warning" role="alert"><p>You are still using the initial password. Please change it below.</p></div>` : ''}
<form method="post" action="${adminUrl('profile')}" class="narrow-form">
  ${HTML.csrfField()}
  ${errorsList(errors)}
  <table class="form-table">
    <tr><th scope="row">User name</th><td><code>${user.login}</code><p class="description">User names cannot be changed.</p></td></tr>
    <tr class="${errors.display_name ? 'form-invalid' : ''}"><th scope="row"><label for="display_name">Display name</label></th><td><input type="text" id="display_name" name="display_name" value="${name}" maxlength="50" class="regular-text">${fieldError(errors, 'display_name')}</td></tr>
  </table>
  <h2>Change Password</h2>
  <p class="description">Leave these empty to keep the current password. 8 characters or more.</p>
  <table class="form-table">
    <tr class="${errors.current ? 'form-invalid' : ''}"><th scope="row"><label for="current">Current password</label></th><td><input type="password" id="current" name="current" autocomplete="current-password" maxlength="1024" class="regular-text">${fieldError(errors, 'current')}</td></tr>
    <tr class="${errors.password ? 'form-invalid' : ''}"><th scope="row"><label for="password">New password</label></th><td><input type="password" id="password" name="password" autocomplete="new-password" maxlength="1024" class="regular-text">${fieldError(errors, 'password')}</td></tr>
    <tr class="${errors.confirm ? 'form-invalid' : ''}"><th scope="row"><label for="confirm">Confirm new password</label></th><td><input type="password" id="confirm" name="confirm" autocomplete="new-password" maxlength="1024" class="regular-text">${fieldError(errors, 'confirm')}</td></tr>
  </table>
  <p class="submit"><button type="submit" class="${button({ intent: 'primary' })}">Update Profile</button></p>
</form>`
  return layout({ title: 'Profile', current: 'profile', body })
}
