// Epaper viewer: zoom, story boxes, clip and share, archive date picker, swipe.
(function () {
  const root = document.getElementById('epaper');
  if (!root) return;
  const ed = root.dataset.ed, pg = root.dataset.pg;
  const W = Number(root.dataset.w) || 0, H = Number(root.dataset.h) || 0;
  const pageBox = document.getElementById('pageImage');
  const lightbox = document.getElementById('lightbox');
  const dialog = document.getElementById('storyDialog');
  let clipping = false, sel = null;

  // Zoom: open the full-resolution page in a scrollable lightbox.
  pageBox.addEventListener('click', (e) => {
    if (clipping || e.target.closest('.areamapper-maparea')) return;
    const img = lightbox.querySelector('img');
    img.src = root.dataset.full;
    lightbox.hidden = false;
    document.body.style.overflow = 'hidden';
  });
  function closeAll() { lightbox.hidden = true; dialog.hidden = true; dialog.querySelector('iframe').src = 'about:blank'; document.body.style.overflow = ''; }
  lightbox.addEventListener('click', closeAll);
  dialog.querySelector('.lb-close').addEventListener('click', closeAll);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeAll(); stopClip(); }
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.key === 'ArrowRight') document.querySelector('.next-page')?.click();
    if (e.key === 'ArrowLeft') document.querySelector('.prev-page')?.click();
  });

  // Story boxes open in a dialog (like the old viewer), or as a page on small screens.
  document.querySelectorAll('.areamapper-maparea').forEach((a) => a.addEventListener('click', (e) => {
    if (window.innerWidth < 768) return; // follow the link
    e.preventDefault();
    dialog.querySelector('iframe').src = a.getAttribute('href') + '?embed=1';
    dialog.hidden = false;
    document.body.style.overflow = 'hidden';
  }));

  // Archive: jump to the edition of a date.
  const dp = document.getElementById('archiveDate');
  dp?.addEventListener('change', () => { if (dp.value) location.href = '/epaper/date/' + dp.value; });

  // Swipe between pages on phones.
  let sx = null;
  pageBox.addEventListener('touchstart', (e) => { if (!clipping && e.touches.length === 1) sx = e.touches[0].clientX; }, { passive: true });
  pageBox.addEventListener('touchend', (e) => {
    if (sx == null) return;
    const dx = e.changedTouches[0].clientX - sx; sx = null;
    if (Math.abs(dx) > 70) document.querySelector(dx < 0 ? '.next-page' : '.prev-page')?.click();
  });

  // Clip: drag a box on the page, then share or download the cut-out.
  const btn = document.getElementById('btnClip');
  const box = document.getElementById('clipBox');
  const actions = document.getElementById('clipActions');
  function startClip() { clipping = true; root.classList.add('clipping'); btn.classList.add('active'); actions.hidden = false; }
  function stopClip() { clipping = false; sel = null; root.classList.remove('clipping'); btn?.classList.remove('active'); actions.hidden = true; box.hidden = true; }
  btn?.addEventListener('click', () => (clipping ? stopClip() : startClip()));
  document.getElementById('clipCancel')?.addEventListener('click', stopClip);

  function pos(e) {
    const r = pageBox.getBoundingClientRect();
    const p = e.touches ? e.touches[0] : e;
    return { x: Math.min(Math.max(p.clientX - r.left, 0), r.width), y: Math.min(Math.max(p.clientY - r.top, 0), r.height), r };
  }
  let start = null;
  function down(e) { if (!clipping) return; e.preventDefault(); start = pos(e); sel = null; box.hidden = false; draw(start, start); }
  function move(e) { if (!clipping || !start) return; e.preventDefault(); draw(start, pos(e)); }
  function up() { start = null; }
  function draw(a, b) {
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(a.x - b.x), h = Math.abs(a.y - b.y);
    Object.assign(box.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
    const sxr = W / a.r.width, syr = H / a.r.height;
    sel = { x: Math.round(x * sxr), y: Math.round(y * syr), w: Math.round(w * sxr), h: Math.round(h * syr) };
  }
  pageBox.addEventListener('mousedown', down); window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
  pageBox.addEventListener('touchstart', down, { passive: false }); pageBox.addEventListener('touchmove', move, { passive: false }); pageBox.addEventListener('touchend', up);

  function clipPath() {
    if (!sel || sel.w < 20 || sel.h < 20) { alert('Drag on the page to select a story first.'); return null; }
    return `${ed}/${pg}/${sel.x}-${sel.y}-${sel.w}-${sel.h}`;
  }
  document.getElementById('clipDownload')?.addEventListener('click', () => {
    const p = clipPath(); if (p) location.href = `/epaper/clip/${p}.jpg?download=1`;
  });
  document.getElementById('clipShare')?.addEventListener('click', async () => {
    const p = clipPath(); if (!p) return;
    const url = `${location.origin}/epaper/c/${p}`;
    const title = document.title;
    if (navigator.share) { try { await navigator.share({ title, url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    window.open('https://api.whatsapp.com/send?text=' + encodeURIComponent(title + ' ' + url), '_blank', 'noopener');
  });
})();
