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
  if (L.reset) {
    // Links can arrive with "&amp;" from some mail apps; read the parameters either way.
    const q = new URLSearchParams(location.search.replace(/&amp;/g, '&'));
    const code = q.get('oobCode');
    let email = '';
    if (!code) {
      // The emailed link can be pasted here: we only need its one-time code.
      document.getElementById('pasteBox').hidden = false;
      document.getElementById('newPassBox').hidden = true;
      form.newpass.required = false; form.newpass2.required = false;
      document.getElementById('pasteGo').addEventListener('click', () => {
        const m = String(form.pasted.value).replace(/&amp;/g, '&').match(/oobCode=([A-Za-z0-9_-]+)/);
        if (!m) return show('That does not look like the link from the email. Copy the whole link and try again.');
        location.href = `/admin/auth-action?mode=resetPassword&oobCode=${m[1]}`;
      });
    }
    try {
      if (!code) throw Object.assign(new Error(''), { quiet: true });
      if (!['resetPassword', null].includes(q.get('mode'))) throw new Error('This link is not valid. Ask for a new one from the sign-in page.');
      email = await fa.verifyPasswordResetCode(auth, code);
      form.email.value = email;
      document.getElementById('resetFor').textContent = `Choose a new password for ${email}.`;
    } catch (x) { if (x.quiet) {} else show(x.code === 'auth/expired-action-code' || x.code === 'auth/invalid-action-code' ? 'This link has expired or was already used. Ask for a new one from the sign-in page.' : msg(x)); }
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); err.hidden = true;
      if (!code) return document.getElementById('pasteGo').click();
      if (form.newpass.value !== form.newpass2.value) return show('The two passwords are different.');
      try {
        await fa.confirmPasswordReset(auth, code, form.newpass.value);
        await finish(await fa.signInWithEmailAndPassword(auth, email, form.newpass.value));
      } catch (x) { show(x.code === 'auth/weak-password' ? 'Use at least 6 characters.' : msg(x)); }
    });
  } else form.addEventListener('submit', async (e) => {
    e.preventDefault(); err.hidden = true;
    try { await finish(await fa.signInWithEmailAndPassword(auth, form.email.value, form.password.value)); } catch (x) { show(msg(x)); }
  });
  if (!L.reset) document.getElementById('googleBtn').addEventListener('click', async () => {
    err.hidden = true;
    try { await finish(await fa.signInWithPopup(auth, new fa.GoogleAuthProvider())); } catch (x) { show(msg(x)); }
  });
  if (!L.reset) document.getElementById('resetBtn').addEventListener('click', async () => {
    const email = form.email.value.trim();
    if (!email) return show('Type your email first, then press this again.');
    try { await fa.sendPasswordResetEmail(auth, email); err.hidden = false; err.style.color = '#18794e'; err.textContent = 'Check your inbox for a link to set your password.'; } catch (x) { show(msg(x)); }
  });
}
