import { useEffect, useState } from 'react';
import { api } from '../api';

export default function Users({ user, branches }) {
  const [users, setUsers] = useState([]);
  const [error, setError] = useState('');
  const [form, setForm] = useState({ username: '', password: '', full_name: '', role: 'staff', branch_id: '' });

  const visibleBranches = user.role === 'admin' ? branches
    : branches.filter((b) => b.id === user.branch_id);

  function load() {
    api('/api/users').then((d) => setUsers(d.users)).catch((e) => setError(e.message));
  }
  useEffect(load, []);

  async function add(e) {
    e.preventDefault();
    try {
      await api('/api/users', { method: 'POST', body: {
        ...form, branch_id: form.role === 'admin' ? null : Number(form.branch_id || user.branch_id),
      } });
      setForm({ username: '', password: '', full_name: '', role: 'staff', branch_id: '' });
      load();
    } catch (err) { setError(err.message); }
  }

  async function remove(id) {
    if (!confirm('Delete this user?')) return;
    try { await api(`/api/users/${id}`, { method: 'DELETE' }); load(); }
    catch (err) { setError(err.message); }
  }

  return (
    <div className="grid">
      {error && <div className="error" style={{ margin: 0 }}>{error}</div>}
      <div className="card">
        <div className="table-wrap"><table>
          <thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Branch</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>{u.full_name}</td><td>{u.username}</td>
                <td><span className="badge">{u.role}</span></td>
                <td>{u.role === 'admin' ? 'All Branches' : (u.branch_name || '—')}</td>
                <td>{u.status}</td>
                <td>{user.role === 'admin' && u.id !== user.id &&
                  <button className="btn danger" onClick={() => remove(u.id)}>Delete</button>}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </div>

      <form className="card" onSubmit={add}>
        <h3 style={{ marginTop: 0 }}>Create User</h3>
        <div className="form-grid">
          <div><label>Full Name</label>
            <input required value={form.full_name} placeholder="Full Name" style={{ width: '100%' }}
              onChange={(e) => setForm({ ...form, full_name: e.target.value })} /></div>
          <div><label>Username</label>
            <input required value={form.username} placeholder="Username" style={{ width: '100%' }}
              onChange={(e) => setForm({ ...form, username: e.target.value })} /></div>
          <div><label>Password</label>
            <input required type="password" value={form.password} placeholder="Password" style={{ width: '100%' }}
              onChange={(e) => setForm({ ...form, password: e.target.value })} /></div>
          <div><label>Role</label>
            <select value={form.role} style={{ width: '100%' }}
              onChange={(e) => setForm({ ...form, role: e.target.value })}>
              <option value="staff">Staff</option>
              <option value="manager">Manager</option>
              {user.role === 'admin' && <option value="admin">Admin (All Branches)</option>}
            </select></div>
          <div><label>Shop / Branch</label>
            <select value={form.role === 'admin' ? '' : form.branch_id}
              disabled={form.role === 'admin' || user.role !== 'admin'}
              style={{ width: '100%' }}
              onChange={(e) => setForm({ ...form, branch_id: e.target.value })}>
              <option value="">{form.role === 'admin' ? 'All Branches' : 'Select branch'}</option>
              {visibleBranches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select></div>
        </div>
        <button className="btn" style={{ marginTop: 14 }}>Create User</button>
      </form>
    </div>
  );
}
