import { useEffect, useState } from 'react';

// Print profiles: pick once per POS PC, saved in localStorage, then every
// receipt auto-scales to that paper. Default 80mm thermal.
export const PRINT_PROFILES = {
  '58mm': { label: '58mm Thermal', page: '58mm auto', margin: '0' },
  '80mm': { label: '80mm Thermal', page: '80mm auto', margin: '0' },
  a5: { label: 'A5', page: 'A5 portrait', margin: '8mm' },
  a4: { label: 'A4', page: 'A4 portrait', margin: '10mm' },
};
const PROFILE_KEY = 'amardokan360-print-profile';
export function savedPrintProfile() {
  const v = localStorage.getItem(PROFILE_KEY);
  return PRINT_PROFILES[v] ? v : '80mm';
}

// Receipt, Lokman Super Shop style (from the demo sample), auto-scaled
// to the selected print profile.
export default function Receipt({ invoice, branchName, username, onClose,
                                  profile: profileProp, onProfileChange }) {
  const [ownProfile, setOwnProfile] = useState(savedPrintProfile);
  const profile = profileProp || ownProfile;
  const setProfile = onProfileChange || setOwnProfile;
  useEffect(() => {
    localStorage.setItem(PROFILE_KEY, profile);
    let el = document.getElementById('receipt-page-size');
    if (!el) { el = document.createElement('style'); el.id = 'receipt-page-size'; document.head.appendChild(el); }
    const p = PRINT_PROFILES[profile];
    el.textContent = `@media print { @page { size: ${p.page}; margin: ${p.margin}; } }`;
  }, [profile]);
  const d = new Date(invoice.created_at || Date.now());
  const sd = invoice.sale_date ? new Date(`${String(invoice.sale_date).slice(0, 10)}T00:00:00`) : d;
  const date = `${String(sd.getDate()).padStart(2, '0')}. ${String(sd.getMonth() + 1).padStart(2, '0')}. ${sd.getFullYear()}`;
  const time = d.toLocaleTimeString('en-US', { hour12: true }).toLowerCase();
  const items = invoice.items || [];
  const totalPcs = items.reduce((s, i) => s + i.qty, 0);
  const gross = items.reduce((s, i) => s + i.rate * i.qty, 0);
  const totalDis = items.reduce((s, i) => s + i.discount * i.qty, 0);
  const net = items.reduce((s, i) => s + i.price * i.qty, 0);
  const numericId = String(invoice.invoice_no || '').replace(/\D/g, '');

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()}>
        <div className={`receipt profile-${profile}`}>
          <h2>লোকমান সুপার শপ</h2>
          <p className="phone">01740717154</p>
          {branchName && <p className="branch">{branchName}</p>}
          <table className="meta"><tbody>
            <tr><td>By {username}</td><td>Invoice ID: #{numericId}</td></tr>
            <tr><td>Name: {invoice.customer_name}<br />Mobile: {invoice.customer_mobile || ''}</td>
                <td>Time: {time}</td></tr>
            <tr><td>Address: {invoice.customer_address || ''}</td><td>Date: {date}</td></tr>
            <tr><td>Invoice Point: {invoice.points_earned}</td>
                <td>Total Point: {invoice.customer_points ?? invoice.points_earned}</td></tr>
          </tbody></table>
          <table style={{ marginTop: 8 }}>
            <thead><tr>
              <th>Name</th><th>Rate</th><th>Pcs</th><th>Total</th><th>Dis</th><th>Total</th><th>Price</th>
            </tr></thead>
            <tbody>
              {items.map((i, idx) => (
                <tr key={idx}>
                  <td>{i.name || i.product_name}
                    {i.description && <div style={{ fontSize: '.85em' }}>{i.description}</div>}</td>
                  <td>{i.rate}</td><td>{i.qty}</td>
                  <td>{i.rate * i.qty}</td><td>{i.discount}</td>
                  <td>{i.discount * i.qty}</td><td>{i.price * i.qty}</td>
                </tr>
              ))}
              <tr style={{ fontWeight: 700 }}>
                <td></td><td></td><td>{totalPcs}</td><td>{gross}</td><td></td>
                <td>{totalDis}</td><td>{net}</td>
              </tr>
            </tbody>
          </table>
          <table style={{ marginTop: 8 }}><tbody>
            <tr><td>Subtotal</td><td>{invoice.subtotal} Tk</td></tr>
            <tr><td>Discount</td><td>{invoice.discount} Tk</td></tr>
            {invoice.vat > 0 && <tr><td>Vat</td><td>{invoice.vat} Tk</td></tr>}
            {invoice.transport > 0 && <tr><td>Transport</td><td>{invoice.transport} Tk</td></tr>}
            <tr style={{ fontWeight: 700 }}><td>Total Bill</td><td>{invoice.total_bill} Tk</td></tr>
            <tr><td>Payment</td><td>{invoice.payment} Tk</td></tr>
            {invoice.points_used > 0 && <tr><td>Point Used</td><td>{invoice.points_used} Tk</td></tr>}
            <tr><td>Receive</td><td>{invoice.receive} Tk</td></tr>
            <tr><td>Change</td><td>{invoice.change_amount} Tk</td></tr>
            {invoice.previous_due > 0 && <tr><td>Previous Due</td><td>{invoice.previous_due} Tk</td></tr>}
            {invoice.due > 0 && <tr><td>Due</td><td>{invoice.due} Tk</td></tr>}
            {(invoice.previous_due > 0 || invoice.due > 0) &&
              <tr style={{ fontWeight: 700 }}><td>Total Due</td>
                <td>{invoice.total_due ?? (Number(invoice.previous_due || 0) + Number(invoice.due || 0))} Tk</td></tr>}
          </tbody></table>
          {(invoice.payment_method || invoice.account) &&
            <p className="branch">{invoice.account || ''} · {invoice.payment_method || ''}</p>}
          {invoice.customer_note && <p className="branch">Note: {invoice.customer_note}</p>}
          {invoice.due_collection_date &&
            <p className="branch">Due Collection: {String(invoice.due_collection_date).slice(0, 10)}</p>}
          <p className="thanks">Thank you for shopping with us</p>
        </div>
        <div className="receipt-actions">
          <select aria-label="Paper size" value={profile} onChange={(e) => setProfile(e.target.value)}>
            {Object.entries(PRINT_PROFILES).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
          </select>
          <button className="btn ghost" onClick={onClose}>New Sale</button>
          <button className="btn" onClick={() => window.print()}>Print</button>
        </div>
      </div>
    </div>
  );
}
