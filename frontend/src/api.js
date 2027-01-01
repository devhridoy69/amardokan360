// API client: attaches JWT, normalizes errors. No preview/demo mode:
// when the backend is unreachable, login and data fail closed.
const TOKEN_KEY = 'amardokan360-token';
const USER_KEY = 'amardokan360-user';

export const auth = {
  get token() { return localStorage.getItem(TOKEN_KEY); },
  get user() { try { return JSON.parse(localStorage.getItem(USER_KEY)); } catch { return null; } },
  save(token, user) {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
    localStorage.removeItem('amardokan360-preview');
  },
  clear() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem('amardokan360-preview');
  },
};

export async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(path, {
      headers: {
        'Content-Type': 'application/json',
        ...(auth.token ? { Authorization: `Bearer ${auth.token}` } : {}),
      },
      ...options,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw { offline: true, message: 'API DOWN — no server connection.' };
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && auth.token) auth.clear();
    if (res.status === 404 && path.startsWith('/api/')) {
      throw { offline: true, message: 'API DOWN — no server connection.' };
    }
    throw { status: res.status, message: data?.error?.message || 'Request failed' };
  }
  return data;
}

export const taka = (n) => '৳' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
