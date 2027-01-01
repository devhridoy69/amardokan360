import { useState } from 'react';
import { api, auth } from '../api';
import BrandLogo from '../components/BrandLogo';

export default function Login({ onLogin }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const data = await api('/api/auth/login', { method: 'POST', body: { username, password } });
      auth.save(data.token, data.user);
      onLogin(data.user);
    } catch (err) {
      setError(err.offline
        ? 'API DOWN — no server connection.'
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
      </div>
    </div>
  );
}
