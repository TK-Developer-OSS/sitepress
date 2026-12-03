// 公開側の 404 のページ(入口が notFound() のあとに出す)。サイトの見た目で、トップと検索へのリンクを出す
import { html } from 'sitepress'
import { layout } from '../lib/site/layout.ts'

export async function render() {
  const body = html`
<main class="max-w-4xl mx-auto px-4 py-24 text-center">
  <h2 class="text-4xl font-bold mb-4">Page not found</h2>
  <p class="text-gray-600 mb-8">Sorry, the page you are looking for does not exist or has moved.</p>
  <p class="space-x-6"><a href="/" class="text-red-600 hover:underline">Go to the home page</a><a href="/search" class="text-red-600 hover:underline">Search the site</a></p>
</main>`
  return layout({ title: 'Page not found', body, noindex: true })
}
