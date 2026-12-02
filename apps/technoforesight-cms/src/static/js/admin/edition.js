// Edition screen: details, PDF/JPG upload (direct to storage), page order, replace, delete.
(function () {
  const $ = (id) => document.getElementById(id);
  const edId = window.ED.id;
  const val = () => {
    const local = $('edPublishedAt').value;
    return {
      title: $('edTitle').value, date: $('edDate').value, status: $('edStatus').value,
      categoryIds: [...document.querySelectorAll('input[name=edcat]:checked')].map((c) => c.value),
      publishedAt: local ? new Date(local + ':00+05:30').toISOString() : undefined,
    };
  };
  $('saveEdition').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    if (edId) { await api('PUT', `/admin/api/editions/${edId}`, val()); toast('Saved'); }
    else { const r = await api('POST', '/admin/api/editions', val()); location.href = `/admin/editions/${r.id}`; }
  }));
  $('delEdition')?.addEventListener('click', async () => {
    if (!confirm('Delete this edition and its story boxes? This cannot be undone.')) return;
    await api('DELETE', `/admin/api/editions/${edId}`); location.href = '/admin/editions';
  });
  $('dupEdition')?.addEventListener('click', async () => { const r = await api('POST', `/admin/api/editions/${edId}/duplicate`); location.href = `/admin/editions/${r.id}`; });
  if (!edId) return;

  // ---- upload
  const dz = $('dropzone'), prog = $('upProgress');
  const setProg = (f, label) => { prog.hidden = false; prog.firstElementChild.style.width = Math.round(f * 100) + '%'; prog.lastElementChild.textContent = label; };
  async function uploadFiles(files, replacePageId) {
    files = [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (!files.length) return;
    const done = [];
    try {
      for (let i = 0; i < files.length; i++) {
        done.push(await directUpload(files[i], (f) => setProg((i + f) / files.length * 0.7, `Uploading ${files[i].name}…`)));
      }
      setProg(0.8, files.some((f) => /pdf/i.test(f.type)) ? 'Converting PDF pages… (up to a minute)' : 'Processing pages…');
      await api('POST', `/admin/api/editions/${edId}/pages`, { files: done, replacePageId });
      setProg(1, 'Done'); location.reload();
    } catch (e) { prog.hidden = true; toast(e.message, true); }
  }
  $('pageFiles').addEventListener('change', (e) => uploadFiles(e.target.files));
  ['dragenter', 'dragover'].forEach((t) => dz.addEventListener(t, (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); dz.classList.add('over'); } }));
  ['dragleave', 'drop'].forEach((t) => dz.addEventListener(t, () => dz.classList.remove('over')));
  dz.addEventListener('drop', (e) => { if (e.dataTransfer.files.length) { e.preventDefault(); uploadFiles(e.dataTransfer.files); } });
  document.querySelectorAll('.replaceFile').forEach((inp) => inp.addEventListener('change', (e) => uploadFiles(e.target.files, e.target.closest('li').dataset.id)));

  // ---- order
  const list = $('pageList');
  const renumber = () => list.querySelectorAll('.pno').forEach((el, i) => { el.textContent = i + 1; });
  list.addEventListener('click', (e) => {
    const li = e.target.closest('li'); if (!li) return;
    if (e.target.closest('.up') && li.previousElementSibling) list.insertBefore(li, li.previousElementSibling);
    if (e.target.closest('.down') && li.nextElementSibling) list.insertBefore(li.nextElementSibling, li);
    if (e.target.closest('.del') && confirm('Remove this page (and its story boxes)? Press "Save page order" to confirm.')) li.remove();
    renumber();
  });
  let drag = null;
  list.addEventListener('dragstart', (e) => { drag = e.target.closest('li'); drag?.classList.add('dragging'); });
  list.addEventListener('dragend', () => { drag?.classList.remove('dragging'); drag = null; renumber(); });
  list.addEventListener('dragover', (e) => {
    if (!drag) return; e.preventDefault();
    const after = [...list.querySelectorAll('li:not(.dragging)')].find((li) => e.clientY < li.getBoundingClientRect().top + li.offsetHeight / 2);
    after ? list.insertBefore(drag, after) : list.appendChild(drag);
  });
  $('savePages')?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const pages = [...list.querySelectorAll('li')].map((li) => ({ id: li.dataset.id, title: li.querySelector('.pi-title').value }));
    await api('PUT', `/admin/api/editions/${edId}/pages`, { pages }); toast('Pages saved');
  }));
})();
