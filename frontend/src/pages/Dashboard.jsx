import { useEffect, useState } from 'react';
import { api, taka } from '../api';

export default function Dashboard({ branchId }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setError('');
    api(`/api/dashboard${branchId ? `?branch_id=${branchId}` : ''}`)
      .then(setData).catch((e) => setError(e.message));
  }, [branchId]);

  if (error) return <div className="notice">{error}</div>;
  if (!data) return <p>Loading…</p>;
  const t = data.today;
  const kpis = [
    ['Today Sales', taka(t.sales)], ['Today Receive', taka(t.received)],
    ['Today Expense', taka(t.expenses)], ['Today Balance', taka(t.balance)],
    ['Today Invoices', t.invoices], ['Due', taka(t.due)],
    ['Stock Quantity', data.stock.qty], ['Stock Value', taka(data.stock.value)],
  ];
  return (
    <div className="grid">
      <div className="grid kpis">
        {kpis.map(([name, value], i) => (
          <div className={`stat ${['c-teal', 'c-green', 'c-orange', 'c-blue', 'c-purple', 'c-pink', 'c-teal', 'c-green'][i % 8]}`} key={name}>
            <div className="lb">{name}</div><div className="vl">{value}</div>
          </div>
        ))}
      </div>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Branch Summary</h3>
        <div className="table-wrap"><table>
          <thead><tr><th>Branch</th><th>Today Sales</th><th>Today Invoices</th></tr></thead>
          <tbody>
            {data.branches.map((b) => (
              <tr key={b.id}><td>{b.name}</td><td>{taka(b.today_sales)}</td><td>{b.today_invoices}</td></tr>
            ))}
          </tbody>
        </table></div>
      </div>
    </div>
  );
}
