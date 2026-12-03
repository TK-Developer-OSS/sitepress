/**
 * claude.ai のコネクターの接続の同意(OAuth の authorize)。管理画面の中なので、ログインしていなければ管理画面のログインに回る(独自認証が先)。
 * 受け付けるのは、AI Access で発行して 1 時間以内・まだ鍵を渡していない client ID と、claude.ai の決まった戻り先だけ。
 * 許可すると、認可コード(2 分・1 回だけ。DB にはハッシュだけ)を付けて claude.ai に戻す。鍵は routes/connector.ts が渡す。
 */
import { html, request, auth, HTML, mcp, type SafeHtml } from 'sitepress'
import { db, connectorUrl, type ConnectorRow } from '../../lib/db/index.ts'
import { getRules, RULE_LABELS } from '../../lib/mcp/rules.ts'
import { layout, adminUrl, button } from '../lib/ui.ts'

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** 戻せない誤り(client ID か戻り先がおかしい)は、claude.ai に戻さずここに出す */
async function problem(message: string): Promise<SafeHtml> {
  return layout({
    title: 'Connect claude.ai', current: 'ai-access',
    body: html`<div class="notice notice-error" role="alert"><p>${message}</p></div>
<p><a href="${adminUrl('ai-access')}">Go to AI Access</a> to issue a new connection.</p>`,
  })
}

export async function render() {
  const p = request.method === 'POST' ? request.body : request.query
  const clientId = str(p.client_id)
  const redirectUri = str(p.redirect_uri)
  const state = str(p.state)
  const row: ConnectorRow | null = await db.connectors.forClient(clientId)
  if (!row) return problem('This connection is not valid. It may have expired (connections are open for 1 hour) or already been used.')
  if (!mcp.isClientRedirect(redirectUri)) return problem('The redirect URL is not one of claude.ai\'s.')
  const me = auth.user()!
  if (me.id !== row.user_id) return problem(`Only the user who issued this connection (${row.login}) can approve it.`)
  const url = connectorUrl(row.path_id)
  const back = (q: Record<string, string>) => mcp.redirectClient(redirectUri, { ...q, ...(state ? { state } : {}), iss: url })
  // 戻せる誤り(RFC 6749 4.1.2.1)
  if (str(p.response_type) !== 'code') back({ error: 'unsupported_response_type' })
  const challenge = str(p.code_challenge)
  if (str(p.code_challenge_method) !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) back({ error: 'invalid_request', error_description: 'PKCE (S256) is required' })
  const resource = str(p.resource)
  if (resource !== '' && resource !== url) back({ error: 'invalid_target' })

  if (request.method === 'POST') {
    if (str(request.body.do) !== 'allow') back({ error: 'access_denied' })
    const code = mcp.randomHex(32)
    if (!(await db.connectors.setCode(row.id, mcp.sha256(code), challenge, redirectUri))) return problem('This connection can no longer be approved. Issue a new one.')
    back({ code })
  }

  const rules = await getRules()
  const keep = (['response_type', 'client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'resource', 'scope'] as const)
    .filter(k => str(p[k]) !== '')
  const body = html`
<p><strong>claude.ai</strong> is asking to connect to this site as you (${me.login}).</p>
<p>Connection: ${row.name}. It works for 1 hour from when it was issued, then stops; it cannot be renewed.</p>
<p>What it can do follows the rules on AI Access:</p>
<ul>${RULE_LABELS.filter(([k]) => k !== 'enabled').map(([k, label]) => html`<li>${label}: ${rules[k] ? 'yes' : 'no'}</li>`)}
<li>Read the site's contents: yes</li></ul>
${rules.enabled ? '' : html`<div class="notice notice-warning"><p>AI access is turned off on AI Access, so requests will be refused until it is turned on.</p></div>`}
<form method="post" action="${adminUrl('connect')}">
  ${HTML.csrfField()}
  ${keep.map(k => html`<input type="hidden" name="${k}" value="${str(p[k])}">`)}
  <p class="submit">
    <button type="submit" name="do" value="allow" class="${button({ intent: 'primary' })}">Allow</button>
    <button type="submit" name="do" value="deny" class="${button({ intent: 'secondary' })}">Deny</button>
  </p>
</form>`
  return layout({ title: 'Connect claude.ai', current: 'ai-access', body })
}
