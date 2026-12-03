// メディア(#24): アップロードした画像の一覧・アップロード・削除。URL をコピーして本文や画像の項目に使う
import { html, request, redirect, HTML, uploads } from 'sitepress'
import { layout, adminUrl, flash, button } from '../lib/ui.ts'

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

const fmtSize = (n: number) => (n >= 1048576 ? `${Math.round(n / 104857.6) / 10} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)

export async function render() {
  if (request.method === 'POST') {
    const b = request.body
    if (str(b.do) === 'delete') {
      flash(uploads.delete(str(b.name)) ? 'Image deleted. Pages that still use its URL will show a broken image.' : 'Could not delete the image.', 'success')
      redirect(adminUrl('media'), 303)
    }
    const up = uploads.save('file')
    if (up === null) flash('Choose an image to upload.', 'error')
    else if (up.ok) flash(`Uploaded: ${up.file.url}`)
    else flash(up.error, 'error')
    redirect(adminUrl('media'), 303)
  }
  const files = uploads.list()
  const limit = `${Math.round((uploads.limit() / 1048576) * 10) / 10}MB`
  const body = html`
<form method="post" action="${adminUrl('media')}" enctype="multipart/form-data" class="upload-box">
  ${HTML.csrfField()}
  <label for="file"><strong>Upload a new image</strong></label>
  <p><input type="file" id="file" name="file" accept="image/jpeg,image/png,image/gif,image/webp" required> <button type="submit" class="${button({ intent: 'primary' })}">Upload</button></p>
  <p class="description">JPEG, PNG, GIF or WebP, up to ${limit} and 8000 × 8000 pixels. Location and other metadata are removed from JPEG and PNG files.</p>
</form>
${files.length === 0 ? html`<p>No images yet.</p>` : html`<div class="media-grid">${files.map(f => html`
  <figure class="media-item">
    <a class="thumb" href="${f.url}" target="_blank" rel="noopener"><img src="${f.url}" alt="" loading="lazy"></a>
    <input type="text" value="${f.url}" readonly aria-label="Image URL" onfocus="this.select()">
    <span class="meta">${f.width} × ${f.height} · ${fmtSize(f.size)}</span>
    <form method="post" action="${adminUrl('media')}" class="inline">${HTML.csrfField()}<input type="hidden" name="name" value="${f.name}"><button type="submit" name="do" value="delete" class="${button({ intent: 'link', tone: 'danger' })}" data-confirm="Delete this image? Pages that use it will show a broken image.">Delete</button></form>
  </figure>`)}</div>`}`
  return layout({ title: 'Media', current: 'media', body })
}
