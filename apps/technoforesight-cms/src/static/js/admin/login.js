// Sign-in: Firebase Authentication (email/password or Google) -> server session cookie.
const L = window.LOGIN;
const form = document.getElementById('loginForm');
const err = document.getElementById('err');
const show = (m) => { err.textContent = m; err.hidden = false; };
async function session(body) {
  const r = await fetch('/admin/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Sign-in failed');
  location.href = L.next && L.next.startsWith('/admin') ? L.next : '/admin';
}
if (L.mode === 'dev') {
  form.addEventListener('submit', (e) => { e.preventDefault(); session({ email: form.email.value }).catch((x) => show(x.message)); });
} else {
  const v = '10.14.1';
  const { initializeApp } = await import(`https://www.gstatic.com/firebasejs/${v}/firebase-app.js`);
  const fa = await import(`https://www.gstatic.com/firebasejs/${v}/firebase-auth.js`);
  const app = initializeApp(L.firebase);
  const auth = fa.getAuth(app);
  await fa.setPersistence(auth, fa.inMemoryPersistence);
  const finish = async (cred) => session({ idToken: await cred.user.getIdToken() });
  const msg = (e) => ({ 'auth/invalid-credential': 'Wrong email or password.', 'auth/wrong-password': 'Wrong email or password.', 'auth/user-not-found': 'No account for this email. Ask your admin to add you.', 'auth/too-many-requests': 'Too many tries. Wait a few minutes.', 'auth/popup-closed-by-user': 'Sign-in window closed.' }[e.code] || e.message);
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); err.hidden = true;
    try { await finish(await fa.signInWithEmailAndPassword(auth, form.email.value, form.password.value)); } catch (x) { show(msg(x)); }
  });
  document.getElementById('googleBtn').addEventListener('click', async () => {
    err.hidden = true;
    try { await finish(await fa.signInWithPopup(auth, new fa.GoogleAuthProvider())); } catch (x) { show(msg(x)); }
  });
  document.getElementById('resetBtn').addEventListener('click', async () => {
    const email = form.email.value.trim();
    if (!email) return show('Type your email first, then press this again.');
    try { await fa.sendPasswordResetEmail(auth, email); err.hidden = false; err.style.color = '#18794e'; err.textContent = 'Check your inbox for a link to set your password.'; } catch (x) { show(msg(x)); }
  });
}
