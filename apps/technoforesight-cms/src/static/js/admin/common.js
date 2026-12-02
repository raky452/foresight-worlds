// Shared admin helpers.
window.api = async function (method, url, body, { form } = {}) {
  const opts = { method, headers: { 'X-Requested-With': 'fetch' }, credentials: 'same-origin' };
  if (form) opts.body = form;
  else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const r = await fetch(url, opts);
  let data = {};
  try { data = await r.json(); } catch {}
  if (!r.ok) { const e = new Error(data.error || `Request failed (${r.status})`); e.status = r.status; throw e; }
  return data;
};
window.toast = function (msg, isErr) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.className = 'toast' + (isErr ? ' err' : ''); t.hidden = false;
  clearTimeout(t._h); t._h = setTimeout(() => { t.hidden = true; }, isErr ? 7000 : 3000);
};
window.busy = async function (btn, fn) {
  if (btn) btn.classList.add('busy');
  try { return await fn(); } catch (e) { toast(e.message, true); throw e; } finally { if (btn) btn.classList.remove('busy'); }
};
window.esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Uploads a file straight to storage via a signed URL, reporting progress.
window.directUpload = function (file, onProgress) {
  return api('POST', '/admin/api/uploads/sign', { filename: file.name, contentType: file.type || 'application/octet-stream' }).then((s) => new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open(s.method || 'PUT', s.url);
    Object.entries(s.headers || {}).forEach(([k, v]) => x.setRequestHeader(k, v));
    if (s.url.startsWith('/')) x.setRequestHeader('X-Requested-With', 'fetch');
    x.upload.onprogress = (e) => e.lengthComputable && onProgress && onProgress(e.loaded / e.total);
    x.onload = () => (x.status < 300 ? resolve({ objectPath: s.objectPath, filename: file.name }) : reject(new Error('Upload failed (' + x.status + ')')));
    x.onerror = () => reject(new Error('Upload failed. Check your connection.'));
    x.send(file);
  }));
};
// Shared TinyMCE setup (TinyMCE 6, MIT licence) for posts and pages.
window.initEditor = function (selector, extra = {}) {
  return tinymce.init({
    selector, height: 560, menubar: false, branding: false, promotion: false,
    plugins: 'autolink link lists image media table code wordcount autoresize fullscreen',
    toolbar: 'undo redo | blocks | bold italic underline | alignleft aligncenter alignright | bullist numlist | link image media table | removeformat code fullscreen',
    block_formats: 'Paragraph=p; Sub-head=h3; Small head=h4; Quote=blockquote',
    content_style: "body{font-family:'Noto Sans Telugu',sans-serif;font-size:18px;line-height:1.8;max-width:760px;margin:12px auto}img{max-width:100%;height:auto}",
    content_css: 'https://fonts.googleapis.com/css2?family=Noto+Sans+Telugu:wght@400;700&display=swap',
    relative_urls: false, convert_urls: false, autoresize_bottom_margin: 40, min_height: 460,
    images_upload_handler: async (blob) => {
      const fd = new FormData(); fd.append('file', blob.blob(), blob.filename());
      const r = await api('POST', '/admin/api/media', null, { form: fd });
      return r.url;
    },
    ...extra,
  });
};
