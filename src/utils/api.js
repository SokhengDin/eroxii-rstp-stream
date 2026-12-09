export const SESSION_EXPIRED_KEY = 'session-expired';

export function authHeaders(extra = {}) {
  const token = localStorage.getItem('auth-token');
  return {
    'Content-Type': 'application/json',
    ...(token ? { 'x-session-token': token } : {}),
    ...extra,
  };
}

export function clearSession() {
  localStorage.removeItem('auth-token');
  localStorage.removeItem('auth-is-admin');
  localStorage.removeItem('auth-username');
}

export async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      ...authHeaders(),
      ...(options.headers || {}),
    },
  });
  if (res.status === 401 && localStorage.getItem('auth-token')) {
    clearSession();
    sessionStorage.setItem(SESSION_EXPIRED_KEY, '1');
    window.location.reload();
  }
  return res;
}

export function maskRtspUrl(url) {
  return String(url || '').replace(/(\/\/[^:/@]+:)[^@/]*@/, '$1••••@');
}
