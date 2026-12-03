/**
 * claude.ai のコネクター用の一時的な入口の OAuth の部分(TK 決定 2026-12-03)。index.php が呼ぶ。MCP そのものは routes/mcp.ts。
 *
 * - まず独自認証: 管理画面にログインした人が AI Access で発行すると、認証セッションごとにランダムな URL
 *   (<管理画面のパス>/mcp/c/<32 桁>)と client ID・secret を払い出す。1 時間で無効。
 * - 同意(authorize)は管理画面の中(admin/pages/connect.ts)。<入口>/authorize は、client ID と戻り先が正しいときだけそこへ回す。
 *   外に開いたログインの画面は作らない。
 * - 登録(Dynamic Client Registration)は受け付けない。client ID と secret は claude.ai の Advanced settings に入れてもらう。
 * - 認可コードは PKCE(S256)が必須で 1 回だけ。鍵(アクセストークン)も 1 回だけ渡し、入口と同じ時刻で切れる。更新の鍵(refresh token)は出さない。
 * - ID が無い・期限切れなら unknown を返し、index.php がふつうの処理に流す(入口があることを見せない)。
 */
import { mcp, site, request } from 'sitepress'
import { db, connectorUrl, type ConnectorRow } from '../lib/db/index.ts'

interface Reply { status: number; body: string; retryAfter?: number; wwwAuthenticate?: string; allow?: string; location?: string; unknown?: boolean }

const json = (status: number, body: unknown, extra: Partial<Reply> = {}): Reply => ({ status, body: JSON.stringify(body), ...extra })
const oauthError = (status: number, error: string, description: string, extra: Partial<Reply> = {}): Reply =>
  json(status, { error, error_description: description }, extra)

/** 許可の画面へ渡すクエリ(OAuth の決まった名前だけ) */
const AUTHORIZE_PARAMS = ['response_type', 'client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'resource', 'scope']

export async function handle(): Promise<Reply> {
  const id = mcp.connector()
  const row = id ? await db.connectors.forPath(id) : null
  if (!row) return { status: 404, body: '', unknown: true }
  const url = connectorUrl(row.path_id)
  const route = mcp.route()
  const method = mcp.method()
  if (route === 'token') {
    if (method !== 'POST') return { status: 405, body: '', allow: 'POST' }
  } else if (method !== 'GET' && method !== 'HEAD') {
    return { status: 405, body: '', allow: 'GET' }
  }
  if (!mcp.originOk()) return oauthError(403, 'invalid_request', 'Forbidden origin')
  switch (route) {
    case 'resource':
      // RFC 9728: 保護されたリソース(MCP のサーバー)の情報
      return json(200, { resource: url, authorization_servers: [url], bearer_methods_supported: ['header'], resource_name: 'sitepress' })
    case 'server':
      // RFC 8414: 認可サーバーの情報(登録の窓口は無い)
      return json(200, {
        issuer: url,
        authorization_endpoint: `${url}/authorize`,
        token_endpoint: `${url}/token`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
        authorization_response_iss_parameter_supported: true,
      })
    case 'authorize':
      return authorize(row)
    case 'token':
      return token(row, url)
  }
  return { status: 404, body: '', unknown: true }
}

/** 許可の画面(管理画面の中)へ回す。この入口の client ID と claude.ai の戻り先のときだけ(違えば戻り先へは返さず、ここで断る) */
function authorize(row: ConnectorRow): Reply {
  const q = request.query
  const str = (v: unknown): string => (typeof v === 'string' ? v : '')
  if (str(q.client_id) !== row.client_id) return oauthError(400, 'invalid_client', 'Unknown client_id')
  if (!mcp.isClientRedirect(str(q.redirect_uri))) return oauthError(400, 'invalid_request', 'redirect_uri is not allowed')
  if (row.token_hash !== '') return oauthError(400, 'invalid_request', 'This connection has already been used. Issue a new one in the admin (AI Access)')
  const qs = AUTHORIZE_PARAMS.filter(k => str(q[k]) !== '').map(k => `${k}=${encodeURIComponent(str(q[k]))}`).join('&')
  return { status: 302, body: '', location: `${site.adminBase}/connect?${qs}` }
}

/** トークンの要求(authorization_code だけ) */
async function token(row: ConnectorRow, url: string): Promise<Reply> {
  const f = mcp.form() as Record<string, string | undefined>
  if (f.grant_type !== 'authorization_code') return oauthError(400, 'unsupported_grant_type', 'Only authorization_code is supported')
  // client の照合(Basic か本文のどちらか一方)
  const viaBasic = f.basicId !== undefined
  if (viaBasic && f.client_secret !== undefined) return oauthError(400, 'invalid_request', 'Use only one client authentication method')
  const clientId = viaBasic ? f.basicId : f.client_id
  const secret = viaBasic ? f.basicSecret : f.client_secret
  if (clientId !== row.client_id) return oauthError(401, 'invalid_client', 'Client authentication failed', { wwwAuthenticate: 'Basic realm="sitepress"' })
  const sc = mcp.check(secret ?? '', row.secret_hash)
  if (sc > 0) return oauthError(429, 'slow_down', `Too many failed attempts. Try again in ${sc} seconds`, { retryAfter: sc })
  if (sc < 0) return oauthError(401, 'invalid_client', 'Client authentication failed', { wwwAuthenticate: 'Basic realm="sitepress"' })
  if (row.token_hash !== '') return oauthError(400, 'invalid_grant', 'This connection has already been used. Issue a new one in the admin (AI Access)')
  // 認可コード(1 回だけ。間違えても消す)
  if (row.code_hash === '' || row.code_expires <= Math.floor(Date.now() / 1000)) return oauthError(400, 'invalid_grant', 'The authorization code is not valid')
  const cc = mcp.check(f.code ?? '', row.code_hash)
  const fail = async (msg: string, wait = 0): Promise<Reply> => {
    await db.connectors.clearCode(row.id)
    return wait > 0 ? oauthError(429, 'slow_down', msg, { retryAfter: wait }) : oauthError(400, 'invalid_grant', msg)
  }
  if (cc > 0) return fail(`Too many failed attempts. Try again in ${cc} seconds`, cc)
  if (cc < 0) return fail('The authorization code is not valid')
  if (f.redirect_uri !== row.code_redirect) return fail('redirect_uri does not match')
  const verifier = f.code_verifier ?? ''
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || mcp.pkceS256(verifier) !== row.code_challenge) return fail('PKCE verification failed')
  if (f.resource !== undefined && f.resource !== url) return fail('resource does not match this server')
  // 鍵を渡す(1 回だけ。入口と同じ時刻で切れる)
  const tok = `spo_${mcp.randomHex(32)}`
  if (!(await db.connectors.setToken(row.id, mcp.sha256(tok)))) return fail('This connection has already been used')
  return json(200, { access_token: tok, token_type: 'Bearer', expires_in: Math.max(1, row.expires_at - Math.floor(Date.now() / 1000)) })
}
