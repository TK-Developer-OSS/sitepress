// AI Access(MCP): AI の入口のルールと鍵。鍵は作った直後の画面に一度だけ出す(DB にはハッシュだけ。セッションにも入れない)
import { html, request, redirect, HTML, site, auth, type SafeHtml } from 'sitepress'
import { db } from '../../lib/db/index.ts'
import { getRules, saveRules, RULE_LABELS, type McpRules } from '../../lib/mcp/rules.ts'
import { layout, adminUrl, flash, button, errorsList, fieldError } from '../lib/ui.ts'

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

export async function render() {
  let errors: Record<string, string> = {}
  let connErrors: Record<string, string> = {}
  let created: { name: string; token: string } | null = null
  let issued: { url: string; clientId: string; clientSecret: string; expiresAt: number } | null = null
  let keyName = ''
  if (request.method === 'POST') {
    const b = request.body
    const action = str(b.do)
    if (action === 'rules') {
      const r = {} as McpRules
      for (const [k] of RULE_LABELS) r[k] = b[k] === '1'
      await saveRules(r)
      flash('Rules saved.')
      redirect(adminUrl('ai-access'), 303)
    } else if (action === 'revoke') {
      flash((await db.apiKeys.revoke(Number(str(b.id)))) ? 'Key revoked. It can no longer be used.' : 'Key not found.', 'success')
      redirect(adminUrl('ai-access'), 303)
    } else if (action === 'issue') {
      const r = await db.connectors.create(str(b.connector_name))
      if (r.ok && r.url && r.clientId && r.clientSecret && r.expiresAt) issued = { url: r.url, clientId: r.clientId, clientSecret: r.clientSecret, expiresAt: r.expiresAt }
      else connErrors = r.errors
    } else if (action === 'close') {
      flash((await db.connectors.revoke(Number(str(b.id)))) ? 'Connection closed. It can no longer be used.' : 'Connection not found.', 'success')
      redirect(adminUrl('ai-access'), 303)
    } else if (action === 'create') {
      keyName = str(b.name)
      const r = await db.apiKeys.create(keyName)
      if (r.ok && r.token) {
        created = { name: keyName.trim(), token: r.token }
        keyName = ''
      } else errors = r.errors
    }
  }
  const rules = await getRules()
  const keys = await db.apiKeys.list()
  const connectors = await db.connectors.list()
  const endpoint = `${site.url}${site.adminBase}/mcp`
  const token = created ? created.token : '<API key>'
  const body = html`
<p>AI tools such as Claude Code can read and edit this site through the MCP endpoint below, without using these screens. Every request needs an API key. Saves go through the same checks as the admin (sanitizing, validation and revisions).</p>
<table class="form-table">
  <tr><th scope="row">Endpoint</th><td><input type="text" class="large-text code" value="${endpoint}" readonly aria-label="Endpoint URL" onfocus="this.select()"><p class="description">Streamable HTTP (JSON responses). Keep this URL private: it contains the admin path.</p></td></tr>
</table>
${created ? keyCreated(created) : ''}

<h2>Rules</h2>
<p class="description">These rules apply to every key.</p>
<form method="post" action="${adminUrl('ai-access')}">
  ${HTML.csrfField()}
  <table class="form-table">
    ${RULE_LABELS.map(([k, label, help]) => html`<tr><th scope="row">${label}</th><td><label><input type="checkbox" name="${k}" value="1" ${rules[k] ? html`checked` : ''}> ${label}</label>${help ? html`<p class="description">${help}</p>` : ''}</td></tr>`)}
  </table>
  <p class="submit"><button type="submit" name="do" value="rules" class="${button({ intent: 'primary' })}">Save Rules</button></p>
</form>

<h2>API Keys</h2>
${keys.length === 0 ? html`<p>No keys yet.</p>` : html`<table class="wp-list-table widefat striped">
  <thead><tr><th scope="col">Name</th><th scope="col">Key</th><th scope="col">User</th><th scope="col">Created</th><th scope="col">Last used</th><th scope="col"></th></tr></thead>
  <tbody>${keys.map(k => html`<tr>
    <td>${k.name}</td><td><code>sp_${k.prefix}_…</code></td><td>${k.user_login}</td><td>${k.created_at}</td>
    <td>${k.last_used_at ? html`${k.last_used_at}<br><span class="description">${k.last_ip}</span>` : '—'}</td>
    <td><form method="post" action="${adminUrl('ai-access')}" class="inline">${HTML.csrfField()}<input type="hidden" name="id" value="${k.id}"><button type="submit" name="do" value="revoke" class="${button({ intent: 'link', tone: 'danger' })}" data-confirm="Revoke this key? Tools that use it will stop working.">Revoke</button></form></td>
  </tr>`)}</tbody>
</table>`}
<form method="post" action="${adminUrl('ai-access')}" class="narrow-form">
  ${HTML.csrfField()}
  ${errorsList(errors)}
  <h3>Add a key</h3>
  <p class="${errors.name ? 'form-invalid' : ''}"><label for="name">Name</label><br><input type="text" id="name" name="name" value="${keyName}" maxlength="50" class="regular-text" placeholder="e.g. Claude Code on my PC" required>${fieldError(errors, 'name')}</p>
  <p class="description">The key acts as you (${auth.user()!.login}): revisions it saves are recorded under your name. Make one key per tool or computer so you can revoke them separately.</p>
  <p class="submit"><button type="submit" name="do" value="create" class="${button({ intent: 'primary' })}">Create Key</button></p>
</form>

<h2>Connecting</h2>
<p>Claude Code:</p>
<pre class="code-block">claude mcp add --transport http sitepress ${endpoint} --header "Authorization: Bearer ${token}"</pre>
<p>Claude on GitHub (GitHub Actions, Claude Code on the web): add <code>.mcp.json</code> to the repository, and put the endpoint URL and the key in the repository's secrets as <code>SITEPRESS_MCP_URL</code> and <code>SITEPRESS_MCP_KEY</code>. Never write the URL or the key in the repository itself. Use a separate key for GitHub so it can be revoked on its own.</p>
<pre class="code-block">{
  "mcpServers": {
    "sitepress": {
      "type": "http",
      "url": "\${SITEPRESS_MCP_URL}",
      "headers": { "Authorization": "Bearer \${SITEPRESS_MCP_KEY}" }
    }
  }
}</pre>
<p>Other MCP clients: use the endpoint URL with the header <code>Authorization: Bearer ${token}</code>. Use HTTPS only.</p>


<h2>claude.ai (one-time connection)</h2>
<p>claude.ai connectors sign in with OAuth, which is not open on this site by default. Issue a connection here: each one gets its own random address for <strong>1 hour</strong>, and the MCP sessions are kept per address. You approve it on a screen inside this admin, so your admin sign-in comes first. The access token is handed out once and stops working when the hour is up; it cannot be renewed. Issue a new connection the next time.</p>
${issued ? connectorIssued(issued) : ''}
${connectors.length === 0 ? '' : html`<table class="wp-list-table widefat striped">
  <thead><tr><th scope="col">Name</th><th scope="col">User</th><th scope="col">Status</th><th scope="col">MCP sessions</th><th scope="col">Expires</th><th scope="col">Last used</th><th scope="col"></th></tr></thead>
  <tbody>${connectors.map(k => html`<tr>
    <td>${k.name}</td><td>${k.user_login}</td><td>${k.connected ? 'Connected' : 'Waiting for approval'}</td><td>${k.sessions}</td><td>${clock(k.expires_at)}</td>
    <td>${k.last_used_at ? html`${k.last_used_at}<br><span class="description">${k.last_ip}</span>` : '—'}</td>
    <td><form method="post" action="${adminUrl('ai-access')}" class="inline">${HTML.csrfField()}<input type="hidden" name="id" value="${k.id}"><button type="submit" name="do" value="close" class="${button({ intent: 'link', tone: 'danger' })}" data-confirm="Close this connection now? claude.ai will lose access.">Close</button></form></td>
  </tr>`)}</tbody>
</table>`}
<form method="post" action="${adminUrl('ai-access')}" class="narrow-form">
  ${HTML.csrfField()}
  ${errorsList(connErrors)}
  <p class="${connErrors.name ? 'form-invalid' : ''}"><label for="connector_name">Name</label><br><input type="text" id="connector_name" name="connector_name" maxlength="50" class="regular-text" placeholder="claude.ai"></p>
  <p class="submit"><button type="submit" name="do" value="issue" class="${button({ intent: 'primary' })}">Issue Connection</button></p>
</form>`
  return layout({ title: 'AI Access', current: 'ai-access', body })
}

/** UNIX 秒を日本時間の 'YYYY-MM-DD HH:MM' に */
function clock(t: number): string {
  const d = new Date(t * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function connectorIssued(k: { url: string; clientId: string; clientSecret: string; expiresAt: number }): SafeHtml {
  const field = (label: string, v: string) => html`<tr><th scope="row">${label}</th><td><input type="text" class="large-text code" value="${v}" readonly aria-label="${label}" onfocus="this.select()"></td></tr>`
  return html`<div class="notice notice-success" role="status">
  <p><strong>Connection issued. Open until ${clock(k.expiresAt)}.</strong> Copy these now: the secret is not stored and will not be shown again.</p>
  <table class="form-table">${field('Server URL', k.url)}${field('OAuth Client ID', k.clientId)}${field('OAuth Client Secret', k.clientSecret)}</table>
  <ol>
    <li>In claude.ai, open Settings → Connectors → Add custom connector.</li>
    <li>Paste the Server URL. Open Advanced settings and paste the Client ID and the Client Secret.</li>
    <li>Add it, then press Connect. This admin opens; sign in if asked, check the screen and press Allow.</li>
  </ol>
</div>`
}

function keyCreated(k: { name: string; token: string }): SafeHtml {
  return html`<div class="notice notice-success" role="status">
  <p><strong>Key created: ${k.name}</strong></p>
  <p>Copy it now. It is not stored and will not be shown again.</p>
  <p><input type="text" class="large-text code" value="${k.token}" readonly aria-label="New API key" onfocus="this.select()"></p>
</div>`
}
