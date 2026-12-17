import { useState } from 'react';
import { api } from '../api';

export default function Branches({ user, branches, reloadBranches }) {
  const [form, setForm] = useState({ name: '', address: '', mobile: '' });
  const [error, setError] = useState('');
  const isAdmin = user.role === 'admin';

  async function add(e) {
    e.preventDefault();
    try {
      await api('/api/branches', { method: 'POST', body: form });
      setForm({ name: '', address: '', mobile: '' });
      reloadBranches();
    } catch (err) { setError(err.message); }
  }

  async function remove(id) {
    if (!confirm('Delete this branch?')) return;
    try { await api(`/api/branches/${id}`, { method: 'DELETE' }); reloadBranches(); }
    catch (err) { setError(err.message); }
  }

  return (
    <div className="grid">
      {error && <div className="error" style={{ margin: 0 }}>{error}</div>}
      <div className="grid kpis">
        {branches.map((b) => (
          <div className="card" key={b.id}>
            <h3 style={{ margin: '0 0 6px' }}>🏪 {b.name}</h3>
            <div style={{ color: 'var(--muted)', fontSize: 14 }}>
              {b.address || '—'}<br />{b.mobile || '—'}
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <span className="badge">{b.status}</span>
              <span className="spacer" />
              {isAdmin && <button className="btn danger" onClick={() => remove(b.id)}>Delete</button>}
            </div>
          </div>
        ))}
      </div>
      {isAdmin && (
        <form className="card" onSubmit={add}>
          <h3 style={{ marginTop: 0 }}>Add Branch</h3>
          <div className="form-grid">
            <div><label>Branch Name</label>
              <input required value={form.name} placeholder="Branch Name" style={{ width: '100%' }}
                onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
            <div><label>Address</label>
              <input value={form.address} placeholder="Address" style={{ width: '100%' }}
                onChange={(e) => setForm({ ...form, address: e.target.value })} /></div>
            <div><label>Mobile</label>
              <input value={form.mobile} placeholder="Mobile" style={{ width: '100%' }}
                onChange={(e) => setForm({ ...form, mobile: e.target.value })} /></div>
          </div>
          <button className="btn" style={{ marginTop: 14 }}>Add Branch</button>
        </form>
      )}
    </div>
  );
}
