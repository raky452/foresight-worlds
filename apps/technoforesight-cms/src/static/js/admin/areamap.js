// Area map editor: draw, move, resize and delete story boxes on an epaper page.
(function () {
  const M = window.MAP;
  const stage = document.getElementById('mapStage');
  const list = document.getElementById('mapList');
  const $ = (id) => document.getElementById(id);
  let maps = M.maps.map((m) => ({ ...m }));
  let sel = -1; const history = [];
  const snap = () => { history.push(JSON.stringify(maps)); if (history.length > 50) history.shift(); };
  const scale = () => M.w / stage.clientWidth;

  function render() {
    stage.querySelectorAll('.mbox').forEach((b) => b.remove());
    const k = 1 / scale();
    maps.forEach((m, i) => {
      const b = document.createElement('div');
      b.className = 'mbox' + (i === sel ? ' sel' : ''); b.dataset.i = i;
      Object.assign(b.style, { left: m.x * k + 'px', top: m.y * k + 'px', width: m.w * k + 'px', height: m.h * k + 'px' });
      b.innerHTML = `<span class="num">${i + 1}</span><span class="grip"></span>`;
      stage.appendChild(b);
    });
    list.innerHTML = maps.map((m, i) => `<li data-i="${i}" class="${i === sel ? 'sel' : ''}">${esc(m.title || 'Story ' + (i + 1))}${m.id ? '' : ' <span class="muted">(new)</span>'}</li>`).join('');
    $('mapDelete').disabled = sel < 0;
    $('mapEdit').hidden = sel < 0;
    if (sel >= 0) { $('mapTitle').value = maps[sel].title || ''; $('mapUrl').value = maps[sel].url || ''; }
  }
  window.addEventListener('resize', render);
  stage.querySelector('img').addEventListener('load', render);

  const pt = (e) => { const r = stage.getBoundingClientRect(); const p = e.touches ? e.touches[0] : e; const s = scale(); return { x: Math.max(0, Math.min(M.w, (p.clientX - r.left) * s)), y: Math.max(0, Math.min(M.h, (p.clientY - r.top) * s)) }; };
  let mode = null, start = null, orig = null;
  function down(e) {
    const p = pt(e);
    const box = e.target.closest('.mbox');
    if (box) {
      sel = Number(box.dataset.i); snap();
      mode = e.target.classList.contains('grip') ? 'resize' : 'move'; start = p; orig = { ...maps[sel] };
    } else {
      snap(); maps.push({ x: p.x, y: p.y, w: 1, h: 1, title: '', url: '' }); sel = maps.length - 1;
      mode = 'draw'; start = p; orig = { ...maps[sel] };
    }
    e.preventDefault(); render();
  }
  function move(e) {
    if (!mode) return; const p = pt(e); const m = maps[sel];
    if (mode === 'draw') { m.x = Math.min(start.x, p.x); m.y = Math.min(start.y, p.y); m.w = Math.abs(p.x - start.x); m.h = Math.abs(p.y - start.y); }
    if (mode === 'move') { m.x = Math.max(0, Math.min(M.w - m.w, orig.x + p.x - start.x)); m.y = Math.max(0, Math.min(M.h - m.h, orig.y + p.y - start.y)); }
    if (mode === 'resize') { m.w = Math.max(20, Math.min(M.w - m.x, orig.w + p.x - start.x)); m.h = Math.max(20, Math.min(M.h - m.y, orig.h + p.y - start.y)); }
    e.preventDefault(); render();
  }
  function up() {
    if (mode === 'draw' && (maps[sel].w < 30 || maps[sel].h < 30)) { maps.splice(sel, 1); sel = -1; history.pop(); }
    mode = null; render();
  }
  stage.addEventListener('mousedown', down); window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
  stage.addEventListener('touchstart', down, { passive: false }); window.addEventListener('touchmove', move, { passive: false }); window.addEventListener('touchend', up);
  list.addEventListener('click', (e) => { const li = e.target.closest('li'); if (li) { sel = Number(li.dataset.i); render(); } });
  $('mapTitle').addEventListener('input', (e) => { if (sel >= 0) { maps[sel].title = e.target.value; list.children[sel].firstChild.textContent = e.target.value || 'Story ' + (sel + 1); } });
  $('mapUrl').addEventListener('input', (e) => { if (sel >= 0) maps[sel].url = e.target.value; });
  $('mapDelete').addEventListener('click', () => { if (sel < 0) return; snap(); maps.splice(sel, 1); sel = -1; render(); });
  $('mapUndo').addEventListener('click', () => { const h = history.pop(); if (h) { maps = JSON.parse(h); sel = -1; render(); } });
  document.addEventListener('keydown', (e) => { if ((e.key === 'Delete' || e.key === 'Backspace') && sel >= 0 && e.target.tagName !== 'INPUT') $('mapDelete').click(); });
  $('mapSave').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const r = await api('PUT', `/admin/api/editions/${M.ed}/pages/${M.page}/maps`, { maps });
    maps = r.maps; sel = -1; render(); toast(`Saved ${maps.length} story boxes`);
  }));
  render();
})();
