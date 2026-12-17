import { useEffect, useState } from 'react';
import { api, auth, backendUnreachable, PREVIEW_CREDENTIALS } from '../api';
import BrandLogo from '../components/BrandLogo';

export default function Login({ onLogin }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Preview is offered only when no backend answers (standalone preview file).
  const [previewAvailable, setPreviewAvailable] = useState(false);

  useEffect(() => { backendUnreachable().then(setPreviewAvailable); }, []);

  function openPreview() {
    onLogin(auth.savePreview());
  }

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const data = await api('/api/auth/login', { method: 'POST', body: { username, password } });
      auth.save(data.token, data.user);
      onLogin(data.user);
    } catch (err) {
      // Backend unreachable + demo credentials = preview mode.
      // A reachable backend rejecting the password never falls back.
      if (err.offline
        && username === PREVIEW_CREDENTIALS.username
        && password === PREVIEW_CREDENTIALS.password) {
        openPreview();
        return;
      }
      if (err.offline) setPreviewAvailable(true);
      setError(err.offline
        ? 'Backend is offline. Use Open Preview below to see the demo.'
        : (err.message || 'Login failed'));
    } finally { setBusy(false); }
  }

  return (
    <div className="login-wrap">
      <div className="card login-card">
        <div className="login-logo"><BrandLogo cls="logo-login" /></div>
        <div className="sub">Sign in to your shop</div>
        <form onSubmit={submit}>
          {error && <div className="error" style={{ margin: 0 }}>{error}</div>}
          <div>
            <label>Username</label>
            <input value={username} onChange={(e) => setUsername(e.target.value)}
              placeholder="Username" autoFocus required style={{ width: '100%' }} />
          </div>
          <div>
            <label>Password</label>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
              placeholder="Password" required style={{ width: '100%' }} />
          </div>
          <button className="btn" disabled={busy}>{busy ? 'Signing in…' : 'Login'}</button>
        </form>
        {previewAvailable && (
          <div style={{ marginTop: 16, textAlign: 'center' }}>
            <button className="btn" type="button" onClick={openPreview}
              style={{ width: '100%', padding: '12px 16px', fontSize: 16 }}>
              ▶ Open Preview
            </button>
            <div style={{ color: 'var(--muted)', fontSize: 13, marginTop: 8 }}>
              Preview mode — demo data, no server needed.<br />
              Demo login: {PREVIEW_CREDENTIALS.username} / {PREVIEW_CREDENTIALS.password}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
