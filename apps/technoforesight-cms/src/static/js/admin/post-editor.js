// Post editor: saving, autosave, tags, featured image, AI panel, Google Docs / Word import.
(function () {
  const P = window.POST;
  const $ = (id) => document.getElementById(id);
  let postId = P.id, updatedAt = P.updatedAt, dirty = false, saving = false;
  let featured = P.featuredImage;
  const tagNames = new Map(window.TAGS.map((t) => [t.id, t.name]));
  let tags = (P.tagIds || []).map((id) => tagNames.get(id)).filter(Boolean);

  initEditor('#content', { setup: (ed) => ed.on('input change undo redo', () => markDirty()) });
  const editor = () => tinymce.get('content');
  ['title', 'subtitle', 'descriptionHtml', 'youtube', 'slug', 'seoTitle', 'seoDescription', 'excerpt', 'editorNotes', 'authorName'].forEach((id) => $(id)?.addEventListener('input', markDirty));
  document.querySelectorAll('input[name=cat], #primaryCategoryId, #status, #publishedAt, #seoNoindex').forEach((el) => el.addEventListener('change', markDirty));
  function markDirty() { dirty = true; $('saveState').textContent = 'Unsaved changes'; }
  window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

  const sched = () => { $('schedWrap').style.display = $('status').value === 'scheduled' ? '' : 'none'; };
  $('status').addEventListener('change', sched); sched();

  // ---- tags
  function renderTags() {
    $('tagBox').innerHTML = tags.map((t, i) => `<span>${esc(t)}<button type="button" data-i="${i}" aria-label="Remove">×</button></span>`).join('');
  }
  $('tagBox').addEventListener('click', (e) => { const i = e.target.dataset.i; if (i != null) { tags.splice(Number(i), 1); renderTags(); markDirty(); } });
  function addTag(name) { name = name.trim(); if (name && !tags.includes(name)) { tags.push(name); renderTags(); markDirty(); } }
  $('tagInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addTag($('tagInput').value); $('tagInput').value = ''; } });
  renderTags();
  async function tagIds() {
    const ids = [];
    for (const name of tags) {
      let id = [...tagNames].find(([, n]) => n === name)?.[0];
      if (!id) { id = (await api('POST', '/admin/api/terms/tag', { name })).id; tagNames.set(id, name); }
      ids.push(id);
    }
    return ids;
  }

  // ---- featured image
  function showFeat() { $('featPreview').innerHTML = featured ? `<img src="/media-webp/c400x225/${esc(featured.path)}" alt="">` : ''; }
  $('featFile').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const fd = new FormData(); fd.append('file', f);
    await busy(e.target.parentElement, async () => { const r = await api('POST', '/admin/api/media', null, { form: fd }); featured = { path: r.path, width: r.width, height: r.height }; showFeat(); markDirty(); });
  });
  $('featRemove').addEventListener('click', () => { featured = null; showFeat(); markDirty(); });
  $('featLib').addEventListener('click', async () => {
    const items = await api('GET', '/admin/api/media');
    $('libGrid').innerHTML = items.map((m) => `<figure data-path="${esc(m.path)}" data-w="${m.width}" data-h="${m.height}"><img loading="lazy" src="/media-webp/300/${esc(m.path)}" alt=""><figcaption><span>${esc(m.name || '')}</span></figcaption></figure>`).join('') || '<p class="muted">No images yet.</p>';
    $('libDialog').showModal();
  });
  $('libGrid').addEventListener('click', (e) => {
    const f = e.target.closest('figure'); if (!f) return;
    featured = { path: f.dataset.path, width: Number(f.dataset.w), height: Number(f.dataset.h) }; showFeat(); markDirty(); $('libDialog').close();
  });

  // ---- save
  async function payload(statusOverride) {
    const local = $('publishedAt').value;
    return {
      title: $('title').value, subtitle: $('subtitle').value, contentHtml: editor().getContent(),
      descriptionHtml: (() => { const v = $('descriptionHtml').value.trim(); return !v || /<\w/.test(v) ? v : '<p>' + esc(v).replace(/\n/g, '<br>') + '</p>'; })(),
      youtube: $('youtube').value, slug: $('slug').value,
      categoryIds: [...document.querySelectorAll('input[name=cat]:checked')].map((c) => c.value),
      primaryCategoryId: $('primaryCategoryId').value, tagIds: await tagIds(), featuredImage: featured,
      seo: { title: $('seoTitle').value, description: $('seoDescription').value, noindex: $('seoNoindex').checked },
      excerpt: $('excerpt').value, editorNotes: $('editorNotes').value, authorName: $('authorName')?.value || undefined,
      status: statusOverride || $('status').value,
      publishedAt: local ? new Date(local + ':00+05:30').toISOString() : undefined,
      updatedAt,
    };
  }
  async function save(statusOverride, { autosave = false, force = false } = {}) {
    if (saving) return;
    if (!$('title').value.trim() && !autosave) { toast('Add a headline first', true); $('title').focus(); return; }
    saving = true; $('saveState').textContent = 'Saving…';
    try {
      const body = { ...(await payload(statusOverride)), autosave, force };
      const r = postId ? await api('PUT', `/admin/api/posts/${postId}`, body) : await api('POST', '/admin/api/posts', body);
      if (!postId) { postId = r.id; history.replaceState(null, '', `/admin/posts/${postId}`); }
      updatedAt = r.updatedAt || new Date().toISOString();
      dirty = false;
      $('status').value = r.status; sched();
      $('saveState').textContent = `Saved ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
      if (!autosave) toast(r.status === 'public' ? 'Published' : r.status === 'pending' ? 'Sent for review' : r.status === 'scheduled' ? 'Scheduled' : 'Saved');
      return r;
    } catch (e) {
      $('saveState').textContent = 'Not saved';
      if (e.status === 409 && !autosave) { if (confirm(e.message + '\n\nOverwrite their changes?')) { saving = false; return save(statusOverride, { force: true }); } }
      else if (!autosave) toast(e.message, true);
    } finally { saving = false; }
  }
  $('btnSave').addEventListener('click', (e) => busy(e.currentTarget, () => save()));
  $('btnPublish').addEventListener('click', (e) => busy(e.currentTarget, () => save(P.canPublish ? ($('status').value === 'scheduled' ? 'scheduled' : 'public') : 'pending')));
  $('btnPreview').addEventListener('click', async (e) => {
    await busy(e.currentTarget, async () => { if (!postId || dirty) await save(postId ? undefined : 'draft'); const r = await api('POST', `/admin/api/posts/${postId}/preview`); window.open(r.url, '_blank'); });
  });
  $('btnDelete')?.addEventListener('click', async () => {
    if (!confirm('Delete this post? This cannot be undone.')) return;
    await api('DELETE', `/admin/api/posts/${postId}`); dirty = false; location.href = '/admin/posts';
  });
  // autosave drafts every 60 s
  setInterval(() => { if (dirty && postId && ['draft', 'pending', 'private'].includes($('status').value)) save(undefined, { autosave: true }); }, 60000);
  document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); } });

  // ---- AI
  const dlg = $('aiDialog'), body = $('aiBody'), foot = $('aiFoot');
  function openDlg(title, html, buttons = []) {
    $('aiTitle').textContent = title; body.innerHTML = html; foot.innerHTML = '';
    for (const b of buttons) { const el = document.createElement('button'); el.type = 'button'; el.className = 'btn ' + (b.cls || ''); el.innerHTML = b.label; el.onclick = b.onClick; foot.appendChild(el); }
    if (!dlg.open) dlg.showModal();
  }
  const loading = (t) => openDlg(t, '<p class="muted">Gemini is working… this usually takes 5 to 20 seconds.</p>');
  const selText = () => editor().selection.getContent({ format: 'text' }).trim();
  const blocks = () => [...editor().getBody().children].filter((el) => /^(P|H2|H3|H4|BLOCKQUOTE|LI|UL|OL)$/.test(el.tagName) && el.textContent.trim());
  const fullText = () => blocks().map((b) => b.innerText.trim()).join('\n\n');
  const note = (r) => `<p class="ai-note">${r.source === 'trial' ? 'Trial key · ' : ''}${esc(r.model)} · check facts before publishing.</p>`;
  async function ai(action, input, title) {
    loading(title);
    try { return await api('POST', `/admin/api/ai/${action}`, input); } catch (e) { openDlg(title, `<p class="err">${esc(e.message)}</p>`, [{ label: 'Close', onClick: () => dlg.close() }]); throw e; }
  }
  const toHtml = (t) => t.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('');

  const handlers = {
    async headlines() {
      const text = `${$('title').value}\n\n${fullText()}`;
      const r = await ai('headlines', { text }, 'Headline options');
      openDlg('Pick a headline', r.options.map((o) => `<div class="option">${esc(o)}</div>`).join('') + note(r));
      body.querySelectorAll('.option').forEach((el) => el.onclick = () => { $('title').value = el.textContent; markDirty(); dlg.close(); });
    },
    async correct() {
      const sel = selText();
      const source = sel || fullText();
      const r = await ai('correct', { text: source }, 'Correct spelling and grammar');
      const changes = wordDiff(source, r.corrected);
      const n = changes.filter((c) => c.type === 'chg').length;
      if (!n) return openDlg('No corrections', '<p>Gemini found nothing to fix.</p>' + note(r), [{ label: 'Close', onClick: () => dlg.close() }]);
      const html = changes.map((c, i) => c.type === 'eq' ? esc(c.text) : `<span class="chg" data-i="${i}">${c.del ? `<del>${esc(c.del)}</del>` : ''}${c.ins ? `<ins>${esc(c.ins)}</ins>` : ''}</span>`).join('');
      openDlg(`${n} correction${n > 1 ? 's' : ''}`, `<p class="muted">Green is new, red is removed. Click a change to reject it.</p><div class="diff">${html}</div>${r.notes?.length ? `<ul class="ai-note">${r.notes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}${note(r)}`, [
        { label: 'Cancel', onClick: () => dlg.close() },
        { label: 'Accept changes', cls: 'primary', onClick: () => {
          const rejected = new Set([...body.querySelectorAll('.chg.rejected')].map((e) => Number(e.dataset.i)));
          const final = changes.map((c, i) => c.type === 'eq' ? c.text : rejected.has(i) ? c.del : c.ins).join('');
          applyText(final, Boolean(sel));
          dlg.close(); markDirty(); toast('Corrections applied');
        } },
      ]);
      body.querySelectorAll('.chg').forEach((el) => el.onclick = () => el.classList.toggle('rejected'));
    },
    async rephrase() {
      const sel = selText();
      if (!sel) return toast('Select a sentence or paragraph to rephrase', true);
      const r = await ai('rephrase', { text: sel }, 'Rephrase');
      openDlg('Pick a version', r.options.map((o) => `<div class="option">${esc(o)}</div>`).join('') + note(r));
      body.querySelectorAll('.option').forEach((el) => el.onclick = () => { editor().selection.setContent(esc(el.textContent)); markDirty(); dlg.close(); });
    },
    async restyle() { await replaceFlow('restyle', 'Restyle'); },
    async translate() { await replaceFlow('translate', 'English → Telugu'); },
    async extras() {
      const r = await ai('extras', { text: fullText(), title: $('title').value }, 'Sub-title, SEO and tags');
      const row = (k, label, v) => `<label class="check"><input type="checkbox" data-k="${k}" checked> <span><b>${label}:</b> ${esc(Array.isArray(v) ? v.join(', ') : v)}</span></label>`;
      openDlg('Suggestions', row('subtitle', 'Sub-title', r.subtitle) + row('summary', 'Summary', r.summary) + row('meta', 'Meta description', r.meta) + row('tags', 'Tags', r.tags) + row('slug', 'URL slug', r.slug) + note(r), [
        { label: 'Cancel', onClick: () => dlg.close() },
        { label: 'Use ticked', cls: 'primary', onClick: () => {
          const on = (k) => body.querySelector(`[data-k=${k}]`).checked;
          if (on('subtitle')) $('subtitle').value = r.subtitle;
          if (on('summary')) $('excerpt').value = r.summary;
          if (on('meta')) $('seoDescription').value = r.meta;
          if (on('slug')) $('slug').value = r.slug;
          if (on('tags')) r.tags.forEach(addTag);
          markDirty(); dlg.close();
        } },
      ]);
    },
  };

  async function replaceFlow(action, title) {
    const sel = selText();
    const r = await ai(action, { text: sel || fullText(), tone: $('tone').value }, title);
    openDlg(title, `<div class="preview-html">${r.html}</div>${note(r)}`, [
      { label: 'Cancel', onClick: () => dlg.close() },
      { label: sel ? 'Replace selection' : 'Replace article', cls: 'primary', onClick: () => {
        if (sel) editor().selection.setContent(r.html); else editor().setContent(r.html);
        markDirty(); dlg.close();
      } },
    ]);
  }

  // Puts corrected text back. Whole-article mode only touches paragraphs that changed,
  // so formatting (bold, links, images) in untouched paragraphs is kept.
  function applyText(text, isSelection) {
    if (isSelection) { editor().selection.setContent(esc(text).replace(/\n/g, '<br>')); return; }
    const bl = blocks(); const parts = text.split(/\n{2,}/);
    editor().undoManager.transact(() => {
      if (parts.length === bl.length) bl.forEach((b, i) => { if (b.innerText.trim() !== parts[i].trim()) b.innerHTML = esc(parts[i]).replace(/\n/g, '<br>'); });
      else editor().setContent(toHtml(text));
    });
  }

  document.querySelectorAll('[data-ai]').forEach((b) => b.addEventListener('click', () => handlers[b.dataset.ai]().catch(() => {})));
  document.querySelector('[data-ai-open=draft]').addEventListener('click', () => {
    openDlg('Draft an article from notes', `<label>Paste notes, a press release (Telugu or English) or a voice-note transcript<textarea id="draftSrc" rows="10"></textarea></label><label>Tone<select id="draftTone"><option value="formal">Formal report</option><option value="breaking">Breaking news</option><option value="feature">Feature</option><option value="simple">Simple Telugu</option></select></label>`, [
      { label: 'Cancel', onClick: () => dlg.close() },
      { label: 'Write draft', cls: 'primary ai', onClick: async () => {
        const text = $('draftSrc').value; const tone = $('draftTone').value;
        try {
          const r = await ai('draft', { text, tone }, 'Drafting');
          openDlg('Draft ready', `<h3>${esc(r.title)}</h3><p class="muted">${esc(r.subtitle)}</p><div class="preview-html">${r.html}</div>${note(r)}`, [
            { label: 'Cancel', onClick: () => dlg.close() },
            { label: 'Use this draft', cls: 'primary', onClick: () => { if (!$('title').value) $('title').value = r.title; if (!$('subtitle').value) $('subtitle').value = r.subtitle; editor().setContent(r.html); markDirty(); dlg.close(); } },
          ]);
        } catch {}
      } },
    ]);
  });

  // ---- imports
  async function useImport(r, viaAi) {
    if (r.title && !$('title').value) $('title').value = r.title;
    editor().setContent(r.contentHtml || '');
    markDirty();
    toast('Imported. Review it, then use Correct or Restyle if needed.');
    if (viaAi) handlers.correct().catch(() => {});
  }
  $('docxFile').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const fd = new FormData(); fd.append('file', f);
    await busy(e.target.parentElement, async () => useImport(await api('POST', '/admin/api/import/docx', null, { form: fd })));
    e.target.value = '';
  });

  // Google Docs: Google's own file picker with the narrow "files you pick" permission (drive.file).
  $('btnDocs').addEventListener('click', (e) => busy(e.currentTarget, pickDoc));
  function loadScript(src) { return new Promise((res, rej) => { if (document.querySelector(`script[src="${src}"]`)) return res(); const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); }); }
  let gToken = null;
  async function pickDoc() {
    const G = window.GOOGLE;
    await Promise.all([loadScript('https://accounts.google.com/gsi/client'), loadScript('https://apis.google.com/js/api.js')]);
    await new Promise((r) => gapi.load('picker', r));
    if (!gToken) {
      gToken = await new Promise((resolve, reject) => {
        const tc = google.accounts.oauth2.initTokenClient({ client_id: G.oauthClientId, scope: 'https://www.googleapis.com/auth/drive.file', callback: (t) => (t.error ? reject(new Error(t.error)) : resolve(t.access_token)) });
        tc.requestAccessToken({ prompt: '' });
      });
    }
    const doc = await new Promise((resolve) => {
      const view = new google.picker.DocsView(google.picker.ViewId.DOCUMENTS).setMode(google.picker.DocsViewMode.LIST);
      const picker = new google.picker.PickerBuilder().addView(view).setOAuthToken(gToken).setDeveloperKey(G.pickerApiKey)
        .setAppId(G.appId || '').setCallback((d) => { if (d.action === 'picked') resolve(d.docs[0]); if (d.action === 'cancel') resolve(null); }).build();
      picker.setVisible(true);
    });
    if (!doc) return;
    const r = await fetch(`https://www.googleapis.com/drive/v3/files/${doc.id}/export?mimeType=text/html`, { headers: { Authorization: `Bearer ${gToken}` } });
    if (r.status === 401) { gToken = null; throw new Error('Google sign-in expired; press Import again.'); }
    if (!r.ok) throw new Error('Could not read that document from Google Drive');
    const html = await r.text();
    await useImport(await api('POST', '/admin/api/import/html', { html, title: doc.name }));
  }
})();
