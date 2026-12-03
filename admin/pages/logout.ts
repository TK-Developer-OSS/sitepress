// ログアウト(#20)。POST だけ(CSRF トークンは入口が照合する)。GET はトップへ戻す
import { request, redirect, site, auth } from 'sitepress'

export function render() {
  if (request.method !== 'POST') redirect(site.adminBase)
  auth.logout()
  redirect(site.adminBase + '/login?loggedout=1', 303)
}
