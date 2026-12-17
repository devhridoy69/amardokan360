import { useEffect, useState } from 'react';
import { api, auth } from './api';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import PosSale from './pages/PosSale';
import Products from './pages/Products';
import Invoices from './pages/Invoices';
import Branches from './pages/Branches';
import Users from './pages/Users';
import BrandLogo from './components/BrandLogo';

/* Old AmarDokan360 demo design shell: deep-teal/green gradient sidebar with
   white logo card + mint menu panel, glass topbar with brand pill and pill
   top-nav, branch switch, manual dark-mode toggle, user menu. */

const ICONS = {
  home: 'M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10',
  file: 'M7 3h7l4 4v14H7zM14 3v4h4M10 12h5M10 16h5',
  box: 'M12 3l8 4v10l-8 4-8-4V7zM4 7l8 4 8-4M12 11v10',
  store: 'M4 10l1-5h14l1 5M4 10a3 3 0 006 0 3 3 0 004 0 3 3 0 006 0M5 13v8h14v-8M9 21v-5h6v5',
  users: 'M9 11a4 4 0 100-8 4 4 0 000 8zM2 21c0-4 3-6 7-6s7 2 7 6M16 11a4 4 0 10-2-7.5M17 15c3 .5 5 2.5 5 6',
  gear: 'M12 15a3 3 0 100-6 3 3 0 000 6zM12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1',
  cart: 'M3 4h2l2.5 12h10L20 8H7M9 20a1 1 0 100-2 1 1 0 000 2zM17 20a1 1 0 100-2 1 1 0 000 2z',
  menu: 'M4 6h16M4 12h16M4 18h16',
  moon: 'M20 14A8 8 0 1110 4a6.5 6.5 0 0010 10z',
  sun: 'M12 17a5 5 0 100-10 5 5 0 000 10zM12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4',
  chev: 'M9 5l7 7-7 7',
  lock: 'M6 11h12v10H6zM9 11V8a3 3 0 016 0v3',
  shield: 'M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6zM9 12l2 2 4-4',
};
const Ic = ({ n }) => (
  <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[n]} /></svg>
);

const PAGES = {
  dashboard: 'Dashboard', pos: 'POS Sale', products: 'Products',
  invoices: 'Invoice List', branches: 'Branches', users: 'Users',
};

export default function App() {
  const [user, setUser] = useState(auth.user);
  const [page, setPage] = useState('dashboard');
  const [branches, setBranches] = useState([]);
  const [branchId, setBranchId] = useState(null);
  const [offline, setOffline] = useState(false);
  const [sideOpen, setSideOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [theme, setTheme] = useState('light');
  const [userMenu, setUserMenu] = useState(false);
  const [openGroup, setOpenGroup] = useState('invoice');

  function loadBranches() {
    api('/api/branches')
      .then((d) => { setBranches(d.branches); setOffline(false); })
      .catch((e) => { if (e.offline) setOffline(true); });
  }

  useEffect(() => {
    if (!user) return;
    loadBranches();
    setBranchId(user.role === 'admin' ? null : user.branch_id);
  }, [user]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  if (!user) return <Login onLogin={setUser} />;

  const canUsers = user.role !== 'staff';
  const posBranchId = branchId ?? branches[0]?.id ?? null;
  const branchName = branchId == null ? 'All Branches'
    : (branches.find((b) => b.id === branchId)?.name || 'Your branch');

  const go = (id) => { setPage(id); setSideOpen(false); setUserMenu(false); };
  const groups = [
    { id: 'home', label: 'Home', icon: 'home', page: 'dashboard' },
    { id: 'invoice', label: 'Invoice', icon: 'file', items: [['pos', 'New Invoice'], ['invoices', 'Invoice List']] },
    { id: 'product', label: 'Product', icon: 'box', items: [['products', 'Products']] },
    { id: 'settings', label: 'Settings', icon: 'gear',
      items: [['branches', 'Shop / Branch'], ...(canUsers ? [['users', 'User']] : [])] },
  ];
  const topNav = [
    { label: 'Invoice', icon: 'file', items: [['pos', 'New Invoice'], ['invoices', 'Invoice List']] },
    { label: 'Product', icon: 'box', items: [['products', 'Products']] },
    { label: 'Settings', icon: 'gear',
      items: [['branches', 'Shop / Branch'], ...(canUsers ? [['users', 'User']] : [])] },
  ];

  return (
    <div className={`layout${collapsed ? ' side-collapsed' : ''}${sideOpen ? ' side-open' : ''}`}>
      <header className="top">
        <div className="brandpill">
          <button type="button" aria-label="Menu"
            onClick={() => (window.innerWidth <= 860 ? setSideOpen(!sideOpen) : setCollapsed(!collapsed))}>
            <Ic n="menu" />
          </button>
          <span className="brand-logo logo-compact" aria-label="AmarDokan360 logo">
            <span className="logo-line logo-line1">আমার</span>
            <span className="logo-line logo-line2">দোকান<span className="logo360">360</span></span>
          </span>
          <span className="brand-name">AmarDokan<b>360</b></span>
        </div>

        <nav className="topnav" aria-label="Main">
          {topNav.map((m) => (
            <div className="tnav" key={m.label}>
              <button type="button"><Ic n={m.icon} />{m.label}</button>
              <div className="drop">
                {m.items.map(([id, label]) => (
                  <a key={id} href="#" onClick={(e) => { e.preventDefault(); go(id); }}>
                    <Ic n="chev" />{label}
                  </a>
                ))}
              </div>
            </div>
          ))}
        </nav>

        <div className="head-tools">
          <label className="branchswitch" title="Select a branch">
            <Ic n="store" /><span>Branch</span>
            <select aria-label="Branch select" disabled={user.role !== 'admin'}
              value={branchId ?? ''} onChange={(e) => setBranchId(e.target.value ? Number(e.target.value) : null)}>
              {user.role === 'admin' && <option value="">All Branches</option>}
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
          <button type="button" className="themebtn"
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
            <Ic n={theme === 'dark' ? 'sun' : 'moon'} />
          </button>
          <div className={`userswitch${userMenu ? ' open' : ''}`}>
            <button type="button" className="userbtn" aria-haspopup="true" title="Account"
              onClick={() => setUserMenu(!userMenu)}>
              <span className="avatar">{(user.full_name || 'U').charAt(0).toUpperCase()}</span>
              <span className="uname">{user.full_name}
                <small>{user.username || user.role} · {user.role} · {branchName}</small>
              </span>
              <Ic n="chev" />
            </button>
            <div className="userdrop" role="menu">
              <h4>{auth.preview ? 'Preview mode — demo data' : 'Account'}</h4>
              <button type="button" onClick={() => go('branches')}><Ic n="store" /> Shop / Branch</button>
              {canUsers && <button type="button" onClick={() => go('users')}><Ic n="shield" /> User &amp; Permission Access</button>}
              <div className="sep" />
              <button type="button" onClick={() => { auth.clear(); setUser(null); }}>
                <Ic n="lock" /> Logout
              </button>
            </div>
          </div>
        </div>
      </header>

      <aside className={`side${sideOpen ? ' open' : ''}`} aria-label="Sidebar">
        <div className="side-head">
          <div className="side-logo">
            <BrandLogo cls="logo-side" />
            <span className="logo-mark">আ<small>360</small></span>
          </div>
          <div className="side-meta">
            <span className="dayspill">365 Days remaining</span>
            <span className="side-admin">{user.full_name} · {branchName}</span>
          </div>
        </div>
        <div className="side-menu">
          {groups.map((g) => g.page ? (
            <div className={`sitem${page === g.page ? ' active' : ''}`} key={g.id}>
              <button type="button" title={g.label} onClick={() => go(g.page)}>
                <Ic n={g.icon} /><span className="slabel">{g.label}</span>
              </button>
            </div>
          ) : (
            <div key={g.id}
              className={`sitem${openGroup === g.id ? ' expanded' : ''}${g.items.some(([id]) => id === page) ? ' active' : ''}`}>
              <button type="button" title={g.label}
                onClick={() => setOpenGroup(openGroup === g.id ? '' : g.id)}>
                <Ic n={g.icon} /><span className="slabel">{g.label}</span>
                <span className="chev"><Ic n="chev" /></span>
              </button>
              <div className="submenu">
                {g.items.map(([id, label]) => (
                  <a key={id} href="#" className={page === id ? 'cur' : ''}
                    onClick={(e) => { e.preventDefault(); go(id); }}>
                    <Ic n="chev" />{label}
                  </a>
                ))}
              </div>
            </div>
          ))}
        </div>
      </aside>
      <div id="scrim" aria-hidden="true" onClick={() => setSideOpen(false)} />

      <main className="content">
        {offline && (
          <div className="notice">
            Backend is offline. Start the API server (backend: npm run dev), then refresh.
          </div>
        )}
        <h1 className="pagetitle">{PAGES[page]}</h1>
        {page === 'dashboard' && <Dashboard branchId={branchId} />}
        {page === 'pos' && <PosSale user={user} branchId={posBranchId} branches={branches} />}
        {page === 'products' && <Products user={user} branchId={branchId} branches={branches} />}
        {page === 'invoices' && <Invoices user={user} branchId={branchId} />}
        {page === 'branches' && <Branches user={user} branches={branches} reloadBranches={loadBranches} />}
        {page === 'users' && <Users user={user} branches={branches} />}
      </main>
    </div>
  );
}
