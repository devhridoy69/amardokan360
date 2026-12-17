// API client: attaches JWT, normalizes errors.
// Preview mode (demo data in-browser) activates ONLY when the backend is
// unreachable — e.g. the single-file preview opened without a server.
// When the real API answers, real auth/data are used; preview never
// bypasses a reachable backend.
import { previewApi, PREVIEW_USER, PREVIEW_CREDENTIALS } from './preview';

const TOKEN_KEY = 'amardokan360-token';
const USER_KEY = 'amardokan360-user';
const PREVIEW_KEY = 'amardokan360-preview';

export const auth = {
  get token() { return localStorage.getItem(TOKEN_KEY); },
  get user() { try { return JSON.parse(localStorage.getItem(USER_KEY)); } catch { return null; } },
  get preview() { return localStorage.getItem(PREVIEW_KEY) === '1'; },
  save(token, user) {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
    localStorage.removeItem(PREVIEW_KEY);
  },
  savePreview() {
    localStorage.setItem(TOKEN_KEY, 'preview');
    localStorage.setItem(USER_KEY, JSON.stringify(PREVIEW_USER));
    localStorage.setItem(PREVIEW_KEY, '1');
    return PREVIEW_USER;
  },
  clear() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem(PREVIEW_KEY);
  },
};

export { PREVIEW_CREDENTIALS };

// True when no backend answers (network error, or a static host returning
// 404 for /api). A real backend answers 400/401, which means reachable.
export async function backendUnreachable() {
  if (import.meta.env.VITE_PREVIEW === '1') return true;
  try {
    const res = await fetch('/api/branches');
    return res.status === 404 || res.status === 405 || res.status === 501;
  } catch {
    return true;
  }
}

export async function api(path, options = {}) {
  if (auth.preview) return previewApi(path, options);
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
    throw { offline: true, message: 'Backend is offline. Start the API server, then refresh.' };
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && auth.token) auth.clear();
    // Static preview host: /api does not exist there at all.
    if (res.status === 404 && path.startsWith('/api/')) {
      throw { offline: true, message: 'Backend is offline. Start the API server, then refresh.' };
    }
    throw { status: res.status, message: data?.error?.message || 'Request failed' };
  }
  return data;
}

export const taka = (n) => '৳' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
