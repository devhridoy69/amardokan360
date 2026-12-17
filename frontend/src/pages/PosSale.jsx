import { useEffect, useMemo, useRef, useState } from 'react';
import { api, taka } from '../api';
import Receipt, { PRINT_PROFILES, savedPrintProfile } from '../components/Receipt';

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const num = (v) => Number(v || 0);

// New Invoice (POS): everything on one screen, no page scroll.
// Save / Save and Print / Save as Draft / Total stay fixed at the bottom.
// Only the cart table scrolls inside itself when there are many rows.
export default function PosSale({ user, branchId, branches }) {
  const [code, setCode] = useState('');
  const [productSearch, setProductSearch] = useState('');
  const [productResults, setProductResults] = useState([]);
  const [cart, setCart] = useState([]);
  // Customer: saved customer selected from backend, or walking (typed).
  const [customerQuery, setCustomerQuery] = useState('');
  const [customerResults, setCustomerResults] = useState([]);
  const [customer, setCustomer] = useState(null); // saved customer object
  const [walkName, setWalkName] = useState('walking');
  const [walkMobile, setWalkMobile] = useState('');
  const [nextInvoiceNo, setNextInvoiceNo] = useState('');
  const [saleDate, setSaleDate] = useState(today());
  const [clock, setClock] = useState(new Date());
  const [account, setAccount] = useState('cash');
  const [method, setMethod] = useState('COD');
  const [receive, setReceive] = useState('');
  const [note, setNote] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [discountValue, setDiscountValue] = useState('');
  const [discountUnit, setDiscountUnit] = useState('tk');
  const [transportValue, setTransportValue] = useState('');
  const [transportUnit, setTransportUnit] = useState('tk');
  const [vatPercent, setVatPercent] = useState('');
  const [pointsUsed, setPointsUsed] = useState('');
  const [usePoints, setUsePoints] = useState(false);
  const [payment, setPayment] = useState('');
  const [profile, setProfile] = useState(savedPrintProfile);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [receipt, setReceipt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const codeRef = useRef(null);
  const videoRef = useRef(null);
  const streamRef = useRef(null);

  const branchName = branches.find((b) => b.id === branchId)?.name || '';
  const previousDue = num(customer?.previous_due);
  const customerPoints = num(customer?.points);

  useEffect(() => { codeRef.current?.focus(); }, [receipt]);
  useEffect(() => {
    const t = setInterval(() => setClock(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => { localStorage.setItem('amardokan360-print-profile', profile); }, [profile]);

  function loadNextInvoice() {
    if (!branchId) return;
    api(`/api/sales/next-invoice?branch_id=${branchId}`)
      .then((d) => setNextInvoiceNo(d.next_invoice_no))
      .catch(() => setNextInvoiceNo(''));
  }
  useEffect(loadNextInvoice, [branchId]);

  // ---- totals (mirrors backend calculation; backend re-computes) ----
  const t = useMemo(() => {
    const lineTotal = cart.reduce((s, i) => s + i.price * i.qty, 0);
    const discount = discountUnit === '%'
      ? (lineTotal * num(discountValue)) / 100 : num(discountValue);
    const transport = transportUnit === '%'
      ? (lineTotal * num(transportValue)) / 100 : num(transportValue);
    const vat = (Math.max(0, lineTotal - discount) * num(vatPercent)) / 100;
    const points = usePoints ? Math.min(num(pointsUsed), customerPoints) : 0;
    const totalBill = Math.max(0, lineTotal - discount + transport + vat - points);
    const pay = payment === '' ? totalBill : num(payment);
    const due = Math.max(0, totalBill - pay);
    const change = Math.max(0, num(receive) - pay);
    return { lineTotal, discount, transport, vat, points, totalBill, pay, due,
             totalDue: previousDue + due, change,
             pointsEarned: Math.floor(totalBill / 100) };
  }, [cart, discountValue, discountUnit, transportValue, transportUnit,
      vatPercent, usePoints, pointsUsed, customerPoints, payment, receive, previousDue]);

  // ---- cart ----
  function addProduct(product) {
    const stock = num(product.branch_qty);
    setCart((prev) => {
      const found = prev.find((i) => i.product_id === product.id);
      if (found) {
        if (found.qty + 1 > stock) {
          setError(`Not enough stock for ${product.name} (available ${stock})`);
          return prev;
        }
        return prev.map((i) => i.product_id === product.id ? { ...i, qty: i.qty + 1 } : i);
      }
      if (stock < 1) { setError(`${product.name} is out of stock in this branch`); return prev; }
      return [...prev, {
        product_id: product.id, name: product.name, barcode: product.barcode,
        description: '', rate: num(product.sell_price),
        discount: num(product.branch_discount),
        price: Math.max(0, num(product.sell_price) - num(product.branch_discount)),
        qty: 1, stock,
      }];
    });
  }

  async function addByCode(e) {
    e?.preventDefault();
    const value = code.trim();
    if (!value) return;
    if (!branchId) { setError('Select a branch first'); return; }
    setError(''); setNotice('');
    try {
      const { product } = await api(`/api/products/barcode/${encodeURIComponent(value)}?branch_id=${branchId}`);
      addProduct(product);
      setCode('');
    } catch (err) { setError(err.message || 'Product not found'); }
    finally { codeRef.current?.focus(); }
  }

  // Product Name search dropdown (branch stock shown).
  useEffect(() => {
    const q = productSearch.trim();
    if (!q || !branchId) { setProductResults([]); return; }
    const timer = setTimeout(() => {
      api(`/api/products?search=${encodeURIComponent(q)}&branch_id=${branchId}`)
        .then((d) => setProductResults(d.products.slice(0, 8).map((p) => {
          const s = (p.stock || []).find((x) => x.branch_id === branchId) || {};
          return { ...p, branch_qty: s.qty || 0, branch_discount: s.discount || 0 };
        })))
        .catch(() => setProductResults([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [productSearch, branchId]);

  // Saved customer search dropdown.
  useEffect(() => {
    const q = customerQuery.trim();
    if (!q || customer) { setCustomerResults([]); return; }
    const timer = setTimeout(() => {
      api(`/api/customers?search=${encodeURIComponent(q)}`)
        .then((d) => setCustomerResults(d.customers))
        .catch(() => setCustomerResults([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [customerQuery, customer]);

  function selectCustomer(c) {
    setCustomer(c);
    setCustomerQuery(c.name);
    setCustomerResults([]);
    setError('');
  }
  function clearCustomer() {
    setCustomer(null);
    setCustomerQuery('');
    setUsePoints(false);
    setPointsUsed('');
  }

  function setQty(id, qty) {
    setCart((prev) => prev
      .map((i) => i.product_id === id
        ? { ...i, qty: Math.min(Math.max(0, qty), i.stock) } : i)
      .filter((i) => i.qty > 0));
  }
  function setDescription(id, description) {
    setCart((prev) => prev.map((i) => i.product_id === id ? { ...i, description } : i));
  }

  // Camera scan where the browser supports BarcodeDetector; otherwise the
  // salesman keeps using the USB scanner / barcode box.
  async function startCamera() {
    setError('');
    if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) {
      setError('Camera scan is not supported in this browser. Use the barcode scanner.');
      codeRef.current?.focus();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia(
        { video: { facingMode: 'environment' } });
      streamRef.current = stream;
      setScanning(true);
      requestAnimationFrame(async () => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        const detector = new window.BarcodeDetector(
          { formats: ['ean_13', 'ean_8', 'code_128', 'code_39', 'qr_code', 'upc_a', 'upc_e'] });
        const tick = async () => {
          if (!streamRef.current) return;
          try {
            const codes = await detector.detect(videoRef.current);
            if (codes[0]?.rawValue) {
              setCode(codes[0].rawValue);
              stopCamera();
              const { product } = await api(
                `/api/products/barcode/${encodeURIComponent(codes[0].rawValue)}?branch_id=${branchId}`);
              addProduct(product);
              setCode('');
              codeRef.current?.focus();
              return;
            }
          } catch { /* keep scanning */ }
          setTimeout(tick, 300);
        };
        tick();
      });
    } catch {
      setError('Camera permission denied. Use the barcode scanner.');
    }
  }
  function stopCamera() {
    streamRef.current?.getTracks().forEach((tr) => tr.stop());
    streamRef.current = null;
    setScanning(false);
  }
  useEffect(() => stopCamera, []);

  function resetForm() {
    setCart([]); setCode(''); setProductSearch('');
    setDiscountValue(''); setTransportValue(''); setVatPercent('');
    setPointsUsed(''); setUsePoints(false);
    setPayment(''); setReceive(''); setNote(''); setDueDate('');
    setSaleDate(today());
    loadNextInvoice();
    if (customer) { // refresh due/points after the sale
      api(`/api/customers/${customer.id}`)
        .then((d) => setCustomer(d.customer)).catch(() => {});
    }
    codeRef.current?.focus();
  }

  async function save(mode) {
    // mode: 'save' | 'print' | 'draft'
    if (!cart.length) { setError('Cart is empty'); return; }
    if (!branchId) { setError('Select a branch first'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      const { invoice } = await api('/api/sales', {
        method: 'POST',
        body: {
          branch_id: branchId,
          status: mode === 'draft' ? 'draft' : 'completed',
          customer_id: customer?.id || null,
          customer_name: customer?.name || walkName || 'Walking Customer',
          customer_mobile: customer?.mobile || walkMobile,
          customer_address: customer?.address || '',
          account, payment_method: method,
          customer_note: note, due_collection_date: dueDate || null,
          sale_date: saleDate || null,
          discount_value: num(discountValue), discount_unit: discountUnit,
          transport_value: num(transportValue), transport_unit: transportUnit,
          vat_percent: num(vatPercent),
          points_used: mode === 'draft' ? 0 : t.points,
          payment: t.pay, receive: num(receive),
          items: cart.map((i) => ({ product_id: i.product_id, qty: i.qty,
                                    description: i.description || undefined })),
        },
      });
      resetForm();
      if (mode === 'print') {
        setReceipt(invoice);
        setTimeout(() => window.print(), 350); // direct to print
      } else {
        setNotice(mode === 'draft'
          ? `Draft saved: ${invoice.invoice_no} (stock not deducted)`
          : `Saved: ${invoice.invoice_no} · Total ${taka(invoice.total_bill)}`);
      }
    } catch (err) { setError(err.message || 'Sale failed'); }
    finally { setBusy(false); }
  }

  const timeText = clock.toLocaleTimeString('en-US',
    { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });

  return (
    <div className="pos-page">
      {/* ---------- top strip: customer / ID / date / time ---------- */}
      <div className="pos-top card">
        <div className="pos-customer">
          <div className="pos-customer-search">
          <label>Customer</label>
          <div className="combo">
            <input value={customerQuery} placeholder="Search customer"
              onChange={(e) => { setCustomerQuery(e.target.value); if (customer) setCustomer(null); }} />
            {customerResults.length > 0 && (
              <div className="combo-list">
                {customerResults.map((c) => (
                  <button key={c.id} type="button" onClick={() => selectCustomer(c)}>
                    <span>{c.name}</span>
                    <small>{c.mobile || ''} · Due {taka(c.previous_due)} · Point {c.points}</small>
                  </button>
                ))}
              </div>
            )}
          </div>
          </div>
          {customer
            ? <div className="pos-customer-info">
                📞 {customer.mobile || '—'} · 🏠 {customer.address || '—'} ·
                Due <b>{taka(previousDue)}</b> · Point <b>{customerPoints}</b>
                <button type="button" className="link-btn" onClick={clearCustomer}>Walking</button>
              </div>
            : <div className="pos-walk">
                <div><label>Name</label>
                  <input value={walkName} placeholder="Customer Name" aria-label="Customer Name"
                    onChange={(e) => setWalkName(e.target.value)} /></div>
                <div><label>Mobile</label>
                  <input value={walkMobile} placeholder="Mobile" aria-label="Mobile"
                    onChange={(e) => setWalkMobile(e.target.value)} /></div>
                <span className="pos-customer-info">Due <b>{taka(0)}</b></span>
              </div>}
        </div>
        <div className="pos-id">
          <label>ID</label>
          <input value={nextInvoiceNo || 'Auto'} readOnly disabled aria-label="Invoice ID"
            title="Invoice ID is automatic and cannot be changed" />
        </div>
        <div className="pos-date">
          <label>Date</label>
          <input type="date" value={saleDate} onChange={(e) => setSaleDate(e.target.value)} />
        </div>
        <div className="pos-time">
          <label>Time</label>
          <input value={timeText} readOnly disabled aria-label="Time" />
        </div>
        {branchName && <span className="badge pos-branch">{branchName}</span>}
      </div>

      {/* ---------- scan strip ---------- */}
      <form className="pos-scan card" onSubmit={addByCode}>
        <div>
          <label>Barcode Machine</label>
          <input ref={codeRef} value={code} autoFocus placeholder="Scan barcode"
            onChange={(e) => setCode(e.target.value)} />
        </div>
        <div className="combo">
          <label>Product Name</label>
          <input value={productSearch} placeholder="Search product"
            onChange={(e) => setProductSearch(e.target.value)} />
          {productResults.length > 0 && (
            <div className="combo-list">
              {productResults.map((p) => (
                <button key={p.id} type="button"
                  onClick={() => { addProduct(p); setProductSearch(''); setProductResults([]); codeRef.current?.focus(); }}>
                  <span>{p.name} <small>({p.barcode})</small></span>
                  <small>Stock {p.branch_qty} · {taka(Math.max(0, num(p.sell_price) - num(p.branch_discount)))}</small>
                </button>
              ))}
            </div>
          )}
        </div>
        <button className="btn pos-scan-btn" type="button" onClick={startCamera}>📷 Scan</button>
      </form>

      {(error || notice) && (
        <div className={error ? 'error pos-msg' : 'notice pos-msg'}>{error || notice}</div>
      )}

      {/* ---------- middle: cart + payment fields | hisab summary ---------- */}
      <div className="pos-middle">
        <div className="pos-left">
          <div className="card pos-cart">
            <div className="pos-cart-scroll">
              <table>
                <thead><tr>
                  <th>#</th><th>Product</th><th>Description</th><th>Price</th>
                  <th>Qty</th><th>Total</th><th></th>
                </tr></thead>
                <tbody>
                  {cart.map((i, idx) => (
                    <tr key={i.product_id}>
                      <td>{idx + 1}</td>
                      <td>{i.name}
                        <div className="pos-stock">Stock: {i.stock}</div></td>
                      <td><input className="pos-desc" value={i.description}
                        placeholder="Description" aria-label="Description"
                        onChange={(e) => setDescription(i.product_id, e.target.value)} /></td>
                      <td>{i.price}</td>
                      <td><div className="row" style={{ flexWrap: 'nowrap', gap: 4 }}>
                        <button className="qty-btn" type="button"
                          onClick={() => setQty(i.product_id, i.qty - 1)}>−</button>
                        <input className="pos-qty" type="number" min="0" value={i.qty}
                          aria-label="Qty"
                          onChange={(e) => setQty(i.product_id, num(e.target.value))} />
                        <button className="qty-btn" type="button"
                          onClick={() => setQty(i.product_id, i.qty + 1)}>+</button>
                      </div></td>
                      <td><b>{taka(i.price * i.qty)}</b></td>
                      <td><button className="btn danger pos-remove" type="button"
                        onClick={() => setQty(i.product_id, 0)}>✕</button></td>
                    </tr>
                  ))}
                  {!cart.length && (
                    <tr><td colSpan="7" style={{ color: 'var(--muted)' }}>
                      Scan a barcode to start. Demo barcode: 1006</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="pos-cart-foot">
              <span>Total Qty: <b>{cart.reduce((s, i) => s + i.qty, 0)}</b></span>
              <span>Line Total: <b>{taka(t.lineTotal)}</b></span>
            </div>
          </div>

          <div className="card pos-payfields">
            <div><label>Account</label>
              <select value={account} onChange={(e) => setAccount(e.target.value)}>
                <option value="cash">cash</option>
                <option value="bank">bank</option>
                <option value="bkash">bKash</option>
                <option value="nagad">Nagad</option>
              </select></div>
            <div><label>Payment Method</label>
              <select value={method} onChange={(e) => setMethod(e.target.value)}>
                <option value="COD">COD</option>
                <option value="Cash">Cash</option>
                <option value="Card">Card</option>
                <option value="bKash">bKash</option>
                <option value="Nagad">Nagad</option>
              </select></div>
            <div><label>Receive</label>
              <input type="number" min="0" value={receive} placeholder="Receive"
                onChange={(e) => setReceive(e.target.value)} /></div>
            <div><label>Change</label>
              <input value={t.change} readOnly disabled aria-label="Change" /></div>
            <div className="pos-note"><label>Customer Note</label>
              <input value={note} placeholder="Customer Note"
                onChange={(e) => setNote(e.target.value)} /></div>
            <div><label>Customer Due Collection Date</label>
              <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></div>
          </div>
        </div>

        <div className="card pos-summary">
          <div className="summary-row"><span>Line Total :</span><b>{taka(t.lineTotal)}</b></div>
          <div className="summary-row"><span>Discount</span><span>{taka(t.discount)}</span></div>
          <div className="pos-inline">
            <input type="number" min="0" value={discountValue} placeholder="Discount"
              aria-label="Discount" onChange={(e) => setDiscountValue(e.target.value)} />
            <select value={discountUnit} aria-label="Discount unit"
              onChange={(e) => setDiscountUnit(e.target.value)}>
              <option value="tk">৳</option><option value="%">%</option>
            </select>
          </div>
          <div className="summary-row"><span>Transport</span><span>{taka(t.transport)}</span></div>
          <div className="pos-inline">
            <input type="number" min="0" value={transportValue} placeholder="Transport"
              aria-label="Transport" onChange={(e) => setTransportValue(e.target.value)} />
            <select value={transportUnit} aria-label="Transport unit"
              onChange={(e) => setTransportUnit(e.target.value)}>
              <option value="tk">৳</option><option value="%">%</option>
            </select>
          </div>
          <div className="summary-row"><span>Point</span>
            <span>{customerPoints} · Earn {t.pointsEarned}</span></div>
          <div className="pos-inline">
            <input type="number" min="0" max={customerPoints} value={pointsUsed}
              placeholder="Point" aria-label="Point" disabled={!customer}
              onChange={(e) => setPointsUsed(e.target.value)} />
            <select value={usePoints ? 'yes' : 'no'} aria-label="Use point"
              disabled={!customer}
              onChange={(e) => setUsePoints(e.target.value === 'yes')}>
              <option value="no">No</option><option value="yes">Yes</option>
            </select>
          </div>
          <div className="summary-row"><span>Previous Due :</span><span>{taka(previousDue)}</span></div>
          <div className="summary-row"><span>Vat :</span><span>{taka(t.vat)}</span></div>
          <div className="pos-inline">
            <input type="number" min="0" value={vatPercent} placeholder="Vat %"
              aria-label="Vat percent" onChange={(e) => setVatPercent(e.target.value)} />
            <span className="pos-unit">%</span>
          </div>
          <div className="summary-row total"><span>Total Bill :</span><span>{taka(t.totalBill)}</span></div>
          <div className="summary-row"><span>Payment</span><b>{taka(t.pay)}</b></div>
          <input type="number" min="0" value={payment} placeholder={String(Math.round(t.totalBill))}
            aria-label="Payment" style={{ width: '100%' }}
            onChange={(e) => setPayment(e.target.value)} />
          <div className="summary-row"><span>Receive :</span><span>{taka(num(receive))}</span></div>
          <div className="summary-row"><span>Change :</span><span>{taka(t.change)}</span></div>
          <div className="summary-row total"><span>Total Due :</span><span>{taka(t.totalDue)}</span></div>
        </div>
      </div>

      {/* ---------- fixed bottom action bar ---------- */}
      <div className="pos-bottombar">
        <button className="btn" disabled={busy || !cart.length} onClick={() => save('save')}>
          💾 {busy ? 'Saving…' : 'Save'}</button>
        <button className="btn" disabled={busy || !cart.length} onClick={() => save('print')}>
          🖨 Save and Print</button>
        <button className="btn ghost" disabled={busy || !cart.length} onClick={() => save('draft')}>
          📝 Save as Draft</button>
        <label className="pos-paper">Paper
          <select value={profile} aria-label="Paper size"
            onChange={(e) => setProfile(e.target.value)}>
            {Object.entries(PRINT_PROFILES).map(([k, p]) =>
              <option key={k} value={k}>{p.label}</option>)}
          </select>
        </label>
        <div className="pos-grand-total"><span>Total</span><b>৳ {t.totalBill.toLocaleString('en-IN')}</b></div>
      </div>

      {scanning && (
        <div className="modal-backdrop" onClick={stopCamera}>
          <div className="card" onClick={(e) => e.stopPropagation()} style={{ textAlign: 'center' }}>
            <video ref={videoRef} playsInline muted
              style={{ width: 'min(420px, 90vw)', borderRadius: 12 }} />
            <p>Point the camera at the barcode</p>
            <button className="btn ghost" onClick={stopCamera}>Close</button>
          </div>
        </div>
      )}

      {receipt && (
        <Receipt invoice={receipt} branchName={branchName} username={user.username}
          profile={profile} onProfileChange={setProfile}
          onClose={() => setReceipt(null)} />
      )}
    </div>
  );
}
