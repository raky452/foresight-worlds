// Small admin screens: categories/tags, static pages, media, redirects, users, settings, AI settings, platform.
(function () {
  const $ = (id) => document.getElementById(id);
  const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
  const reload = () => location.reload();

  // ---- categories & tags
  if (window.KIND) {
    const kind = window.KIND;
    on('addTerm', 'click', (e) => busy(e.currentTarget, async () => { await api('POST', `/admin/api/terms/${kind}`, { name: $('newName').value, slug: $('newSlug').value }); reload(); }));
    $('termTable').addEventListener('click', async (e) => {
      const tr = e.target.closest('tr'); if (!tr) return;
      const id = tr.dataset.id;
      if (e.target.closest('.t-save')) await busy(e.target.closest('button'), async () => { await api('PUT', `/admin/api/terms/${kind}/${id}`, { name: tr.querySelector('.t-name').value, slug: tr.querySelector('.t-slug').value, order: tr.querySelector('.t-order')?.value, featured: tr.querySelector('.t-featured')?.checked }); toast('Saved'); });
      if (e.target.closest('.t-del') && confirm('Delete? Posts keep their text but lose this label.')) { await api('DELETE', `/admin/api/terms/${kind}/${id}`); tr.remove(); }
    });
  }

  // ---- static page editor
  const pe = $('pageEditor');
  if (pe) {
    initEditor('#pgContent', { height: 500 });
    on('pgSave', 'click', (e) => busy(e.currentTarget, async () => {
      const slug = pe.dataset.slug || 'new';
      const r = await api('PUT', `/admin/api/pages/${slug}`, { title: $('pgTitle').value, slug: $('pgSlug')?.value, contentHtml: tinymce.get('pgContent').getContent(), status: $('pgStatus').value });
      toast('Saved'); if (!pe.dataset.slug) location.href = `/admin/pages/${r.slug}`;
    }));
    on('pgDelete', 'click', async () => { if (confirm('Delete this page?')) { await api('DELETE', `/admin/api/pages/${pe.dataset.slug}`); location.href = '/admin/pages'; } });
  }

  // ---- media
  on('mediaFiles', 'change', async (e) => {
    const lbl = e.target.parentElement;
    await busy(lbl, async () => { for (const f of e.target.files) { const fd = new FormData(); fd.append('file', f); await api('POST', '/admin/api/media', null, { form: fd }); } });
    reload();
  });
  $('mediaGrid')?.addEventListener('click', async (e) => {
    const fig = e.target.closest('figure'); if (!fig) return;
    if (e.target.closest('.copy')) { await navigator.clipboard.writeText(location.origin + e.target.dataset.url); toast('Link copied'); }
    if (e.target.closest('.mdel') && confirm('Remove from the library? Posts already using it keep working.')) { await api('DELETE', `/admin/api/media/${fig.dataset.id}`); fig.remove(); }
  });

  // ---- redirects
  on('rAdd', 'click', (e) => busy(e.currentTarget, async () => { await api('POST', '/admin/api/redirects', { from: $('rFrom').value, to: $('rTo').value }); reload(); }));
  document.querySelectorAll('.rdel').forEach((b) => b.addEventListener('click', async () => { const tr = b.closest('tr'); await api('DELETE', `/admin/api/redirects/${tr.dataset.id}`); tr.remove(); }));

  // ---- users
  on('uAdd', 'click', (e) => busy(e.currentTarget, async () => { await api('POST', '/admin/api/users', { name: $('uName').value, email: $('uEmail').value, role: $('uRole').value }); reload(); }));
  document.querySelectorAll('tr[data-uid]').forEach((tr) => {
    const uid = tr.dataset.uid;
    tr.querySelector('.u-save').onclick = (e) => busy(e.currentTarget, async () => { await api('PUT', `/admin/api/users/${encodeURIComponent(uid)}`, { role: tr.querySelector('.u-role').value }); toast('Saved'); });
    tr.querySelector('.u-setpass').onclick = (e) => busy(e.currentTarget, async () => { const f = tr.querySelector('.u-pass'); await api('PUT', `/admin/api/users/${encodeURIComponent(uid)}/password`, { password: f.value }); f.value = ''; toast('Password set'); });
    tr.querySelector('.u-disable').onclick = (e) => busy(e.currentTarget, async () => { await api('PUT', `/admin/api/users/${encodeURIComponent(uid)}`, { disabled: e.currentTarget.textContent.trim() === 'Disable' }); reload(); });
    tr.querySelector('.u-remove').onclick = async () => { if (confirm('Remove this person from the newsroom?')) { await api('PUT', `/admin/api/users/${encodeURIComponent(uid)}`, { remove: true }); tr.remove(); } };
  });

  // ---- settings (generic nested form -> JSON)
  const sf = $('settingsForm');
  if (sf) {
    sf.addEventListener('submit', (e) => {
      e.preventDefault();
      const out = {};
      for (const el of sf.elements) {
        if (!el.name || el.type === 'file') continue;
        if (el.name.endsWith('[]')) { const k = el.name.slice(0, -2); out[k] = out[k] || []; if (el.checked) out[k].push(el.value); continue; }
        const v = el.type === 'checkbox' ? el.checked : el.hasAttribute('data-lines') ? el.value.split('\n').map((s) => s.trim()).filter(Boolean) : el.value;
        const path = el.name.split('.'); let o = out;
        while (path.length > 1) { const k = path.shift(); o = o[k] = o[k] || {}; }
        o[path[0]] = v;
      }
      busy(sf.querySelector('[type=submit]'), async () => { await api('PUT', '/admin/api/settings', out); toast('Settings saved'); });
    });
    sf.querySelectorAll('.assetUpload').forEach((inp) => inp.addEventListener('change', async () => {
      const fd = new FormData(); fd.append('file', inp.files[0]);
      await busy(inp.parentElement, async () => { const r = await api('POST', '/admin/api/media', null, { form: fd }); sf.elements[inp.dataset.target].value = r.path; toast('Uploaded. Press Save settings.'); });
    }));
    on('rebuild', 'click', (e) => busy(e.currentTarget, async () => { const r = await api('POST', '/admin/api/maintenance/rebuild'); toast(`Rebuilt: ${r.posts} posts, ${r.editions} editions`); }));
  }

  // ---- AI settings
  on('saveKey', 'click', (e) => busy(e.currentTarget, async () => { if (!$('apiKey').value.trim()) throw new Error('Paste the key first'); await api('PUT', '/admin/api/settings/ai', { apiKey: $('apiKey').value }); toast('Key saved and working'); setTimeout(reload, 800); }));
  on('removeKey', 'click', async () => { if (confirm('Remove the Gemini key? The AI buttons will stop working.')) { await api('PUT', '/admin/api/settings/ai', { removeKey: true }); reload(); } });
  on('saveAi', 'click', (e) => busy(e.currentTarget, async () => { await api('PUT', '/admin/api/settings/ai', { enabled: $('aiEnabled').checked, model: $('model').value, fallbackModel: $('fallbackModel').value, styleGuide: $('styleGuide').value }); toast('AI settings saved'); }));
  on('listModels', 'click', (e) => busy(e.currentTarget, async () => { const r = await api('POST', '/admin/api/settings/ai/models'); $('modelList').innerHTML = r.models.map((m) => `<option value="${esc(m)}">`).join(''); toast(`${r.models.length} models available; pick one in the boxes above`); }));

  // ---- platform
  on('psAdd', 'click', (e) => busy(e.currentTarget, async () => { await api('POST', '/admin/api/platform/sites', { id: $('psId').value, name: $('psName').value, domains: $('psDomains').value }); reload(); }));
  document.querySelectorAll('tr[data-id] .p-save').forEach((b) => b.addEventListener('click', () => { const tr = b.closest('tr'); busy(b, async () => { await api('PUT', `/admin/api/platform/sites/${tr.dataset.id}`, { domains: tr.querySelector('.p-domains').value }); toast('Saved'); }); }));
  document.querySelectorAll('tr[data-id] .p-toggle').forEach((b) => b.addEventListener('click', () => { const tr = b.closest('tr'); if (confirm(`${b.textContent} this site?`)) busy(b, async () => { await api('PUT', `/admin/api/platform/sites/${tr.dataset.id}`, { status: b.dataset.status }); reload(); }); }));
})();
