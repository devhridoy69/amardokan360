import { useEffect, useState } from 'react';
import { api, taka } from '../api';

export default function Products({ user, branchId, branches }) {
  const [products, setProducts] = useState([]);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ name: '', barcode: '', group_name: 'General', buy_price: '', sell_price: '' });
  const [selected, setSelected] = useState({}); // branch_id -> { qty, discount }

  const visibleBranches = user.role === 'admin' ? branches
    : branches.filter((b) => b.id === user.branch_id);
  const canEdit = user.role !== 'staff';

  function load() {
    const q = new URLSearchParams();
    if (branchId) q.set('branch_id', branchId);
    if (search) q.set('search', search);
    api(`/api/products?${q}`).then((d) => setProducts(d.products))
      .catch((e) => setError(e.message));
  }
  useEffect(load, [branchId]);

  function toggleBranch(id) {
    setSelected((prev) => {
      const next = { ...prev };
      if (next[id]) delete next[id]; else next[id] = { qty: '', discount: '' };
      return next;
    });
  }

  async function saveProduct(e) {
    e.preventDefault();
    const stocks = Object.entries(selected).map(([branch_id, v]) => ({
      branch_id: Number(branch_id), qty: Number(v.qty || 0), discount: Number(v.discount || 0),
    }));
    if (!stocks.length) { setError('Select at least one shop'); return; }
    try {
      await api('/api/products', { method: 'POST', body: {
        ...form, buy_price: Number(form.buy_price || 0), sell_price: Number(form.sell_price || 0), stocks,
      } });
      setShowForm(false); setSelected({});
      setForm({ name: '', barcode: '', group_name: 'General', buy_price: '', sell_price: '' });
      load();
    } catch (err) { setError(err.message); }
  }

  const branchName = (id) => branches.find((b) => b.id === id)?.name || `#${id}`;

  return (
    <div className="grid">
      {error && <div className="error" style={{ margin: 0 }}>{error}</div>}
      <div className="card">
        <div className="row">
          <input value={search} placeholder="Search product" style={{ flex: 1, minWidth: 200 }}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && load()} />
          <button className="btn ghost" onClick={load}>Search</button>
          {canEdit && <button className="btn" onClick={() => setShowForm(!showForm)}>New Product</button>}
        </div>
        <div className="table-wrap" style={{ marginTop: 12 }}><table>
          <thead><tr><th>Product</th><th>Code</th><th>Group</th><th>Buy</th><th>Sell</th><th>Branch Stock</th></tr></thead>
          <tbody>
            {products.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td><td>{p.barcode}</td><td>{p.group_name}</td>
                <td>{taka(p.buy_price)}</td><td>{taka(p.sell_price)}</td>
                <td>{p.stock.length
                  ? p.stock.map((s) => `${branchName(s.branch_id)}: ${s.qty}${s.discount ? ` (−${s.discount})` : ''}`).join(' · ')
                  : '—'}</td>
              </tr>
            ))}
            {!products.length && <tr><td colSpan="6" style={{ color: 'var(--muted)' }}>No products found</td></tr>}
          </tbody>
        </table></div>
      </div>

      {showForm && (
        <form className="card" onSubmit={saveProduct}>
          <h3 style={{ marginTop: 0 }}>New Product</h3>
          <div className="form-grid">
            <div><label>Product Name</label>
              <input required value={form.name} placeholder="Product Name" style={{ width: '100%' }}
                onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
            <div><label>Product Code / QR / Barcode</label>
              <input required value={form.barcode} placeholder="Product Code" style={{ width: '100%' }}
                onChange={(e) => setForm({ ...form, barcode: e.target.value })} /></div>
            <div><label>Group</label>
              <input value={form.group_name} placeholder="Group" style={{ width: '100%' }}
                onChange={(e) => setForm({ ...form, group_name: e.target.value })} /></div>
            <div><label>Buy Price</label>
              <input type="number" min="0" value={form.buy_price} placeholder="Buy Price" style={{ width: '100%' }}
                onChange={(e) => setForm({ ...form, buy_price: e.target.value })} /></div>
            <div><label>Sell Price</label>
              <input type="number" min="0" value={form.sell_price} placeholder="Sell Price" style={{ width: '100%' }}
                onChange={(e) => setForm({ ...form, sell_price: e.target.value })} /></div>
          </div>

          <h4>Select Shops for This Product</h4>
          {user.role === 'admin' && (
            <div className="row" style={{ marginBottom: 10 }}>
              <button type="button" className="btn ghost"
                onClick={() => setSelected(Object.fromEntries(
                  visibleBranches.map((b) => [b.id, selected[b.id] || { qty: '', discount: '' }])))}>All Shops</button>
              <button type="button" className="btn ghost" onClick={() => setSelected({})}>Clear</button>
              <span className="badge">{Object.keys(selected).length} selected</span>
            </div>
          )}
          <div className="shop-picker">
            {visibleBranches.map((b) => (
              <div key={b.id} className={`shop-card ${selected[b.id] ? 'selected' : ''}`}
                onClick={() => toggleBranch(b.id)}>
                <div className="name">🏪 {b.name} {selected[b.id] ? '✓' : ''}</div>
                <div className="meta">{b.address || ''} {b.mobile || ''}</div>
                {selected[b.id] && (
                  <div className="row" onClick={(e) => e.stopPropagation()}>
                    <input type="number" min="0" placeholder="Stock Quantity" style={{ width: 120 }}
                      value={selected[b.id].qty}
                      onChange={(e) => setSelected({ ...selected, [b.id]: { ...selected[b.id], qty: e.target.value } })} />
                    <input type="number" min="0" placeholder="Discount" style={{ width: 100 }}
                      value={selected[b.id].discount}
                      onChange={(e) => setSelected({ ...selected, [b.id]: { ...selected[b.id], discount: e.target.value } })} />
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="row" style={{ marginTop: 16 }}>
            <button className="btn" type="submit">Save Product</button>
            <button className="btn ghost" type="button" onClick={() => setShowForm(false)}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}
