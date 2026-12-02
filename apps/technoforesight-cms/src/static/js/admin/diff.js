// Word-level diff (LCS) for showing AI corrections as tracked changes.
window.wordDiff = function (a, b) {
  const A = a.split(/(\s+)/), B = b.split(/(\s+)/);
  const n = A.length, m = B.length;
  if (n * m > 4e6) return [{ type: 'del', text: a }, { type: 'ins', text: b }];
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = []; let i = 0, j = 0;
  const push = (type, text) => { const l = out[out.length - 1]; if (l && l.type === type) l.text += text; else out.push({ type, text }); };
  while (i < n && j < m) {
    if (A[i] === B[j]) { push('eq', A[i]); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) { push('del', A[i]); i++; } else { push('ins', B[j]); j++; }
  }
  while (i < n) push('del', A[i++]);
  while (j < m) push('ins', B[j++]);
  // group adjacent del+ins into one change
  const changes = [];
  for (let k = 0; k < out.length; k++) {
    const p = out[k];
    if (p.type === 'eq') changes.push(p);
    else if (p.type === 'del' && out[k + 1]?.type === 'ins') { changes.push({ type: 'chg', del: p.text, ins: out[k + 1].text }); k++; }
    else changes.push({ type: 'chg', del: p.type === 'del' ? p.text : '', ins: p.type === 'ins' ? p.text : '' });
  }
  return changes;
};
