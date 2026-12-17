import { useEffect, useState } from 'react';
import { api, taka } from '../api';
import Receipt from '../components/Receipt';

export default function Invoices({ user, branchId }) {
  const [invoices, setInvoices] = useState([]);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState(null);

  useEffect(() => {
    api(`/api/invoices${branchId ? `?branch_id=${branchId}` : ''}`)
      .then((d) => setInvoices(d.invoices)).catch((e) => setError(e.message));
  }, [branchId]);

  async function view(id) {
    try {
      const { invoice } = await api(`/api/invoices/${id}`);
      setReceipt(invoice);
    } catch (e) { setError(e.message); }
  }

  return (
    <div className="card">
      {error && <div className="error">{error}</div>}
      <div className="table-wrap"><table>
        <thead><tr><th>Invoice</th><th>Date</th><th>Branch</th><th>Customer</th>
          <th>Total Bill</th><th>Payment</th><th>Due</th><th>Status</th><th></th></tr></thead>
        <tbody>
          {invoices.map((i) => (
            <tr key={i.id}>
              <td>{i.invoice_no}</td>
              <td>{new Date(i.created_at).toLocaleString()}</td>
              <td>{i.branch_name}</td><td>{i.customer_name}</td>
              <td>{taka(i.total_bill)}</td><td>{taka(i.payment)}</td><td>{taka(i.due)}</td>
              <td><span className="badge">{i.status}</span></td>
              <td><button className="btn ghost" onClick={() => view(i.id)}>View / Print</button></td>
            </tr>
          ))}
          {!invoices.length && <tr><td colSpan="9" style={{ color: 'var(--muted)' }}>No invoices yet</td></tr>}
        </tbody>
      </table></div>
      {receipt && (
        <Receipt invoice={receipt} username={user.username} onClose={() => setReceipt(null)} />
      )}
    </div>
  );
}
