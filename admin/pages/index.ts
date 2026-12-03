// ダッシュボード
import { html, auth } from 'sitepress'
import { db } from '../../lib/db/index.ts'
import { importSeed } from '../../lib/db/seed.ts'
import { layout, adminUrl, STATUS_LABEL, fmtDate, nodeUrl, flash } from '../lib/ui.ts'

export async function render() {
  // 空の DB なら、最初からある仮想データベース(articles・pages)を作り、サイトの投稿データ(seed/site.ts。あれば)を取り込む
  if (await db.init()) {
    const n = await importSeed()
    flash(n > 0 ? `Created the initial virtual databases (Posts and Pages) and imported ${n} posts from the site data.` : 'Created the initial virtual databases (Posts and Pages).')
  }
  const vdbs = (await db.nodes.vdbs()).filter(v => !v.hidden)
  const counts = await db.nodes.counts()
  const lists = (await Promise.all(vdbs.map(v => db.nodes.children(v.id)))).flat().filter(n => n.kind !== 'dir')
  const titles: Record<number, string> = Object.fromEntries(lists.map(l => [l.id, l.title]))
  const recent = await db.recent(10)
  const defaultPw = await db.users.usesDefaultPassword(auth.user()!.id)
  const body = html`
${defaultPw ? html`<div class="notice notice-warning" role="alert"><p>You are still using the initial password (<code>admin</code>). <a href="${adminUrl('profile')}">Change it on your Profile</a>.</p></div>` : ''}
<div class="dashboard">
  <section class="postbox">
    <h2>At a Glance</h2>
    <ul class="glance">${lists.map(l => html`<li><a href="${nodeUrl(l)}">${l.kind === 'scalar' ? l.title : html`${counts[l.id] ?? 0} ${l.title}`}</a></li>`)}</ul>
  </section>
  <section class="postbox">
    <h2>Recently Updated</h2>
    ${recent.length === 0
      ? html`<p>No records yet.</p>`
      : html`<ul class="activity">${recent.map(r => html`<li><span class="date">${fmtDate(r.updated_at)}</span> <a href="${adminUrl('edit', { id: r.id })}">${r.title || '(no title)'}</a> <span class="meta">${titles[r.list_id] ?? ''} — ${STATUS_LABEL[r.status]}</span></li>`)}</ul>`}
  </section>
  <section class="postbox">
    <h2>Quick Draft</h2>
    <ul>${lists.filter(l => l.kind === 'list' && !l.config.parent_list).map(l => html`<li><a href="${adminUrl('edit', { list: l.id })}">Add New ${l.title}</a></li>`)}</ul>
  </section>
</div>`
  return layout({ title: 'Dashboard', current: 'dashboard', body })
}
