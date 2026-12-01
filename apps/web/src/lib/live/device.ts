/**
 * Device identity. crypto.randomUUID only exists in secure contexts (HTTPS / localhost);
 * a phone opening http://192.168.x.x on the venue Wi-Fi is NOT one, so fall back to
 * getRandomValues, which is available everywhere.
 */
export function uuid(): string {
  if (typeof crypto.randomUUID === 'function' && window.isSecureContext) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function store(key: string, value?: string): string | null {
  try {
    if (value !== undefined) localStorage.setItem(key, value);
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

let memoryId: string | null = null;
export function deviceId(): string {
  const existing = store('vs.deviceId');
  if (existing) return existing;
  const id = memoryId ?? uuid();
  memoryId = id;
  store('vs.deviceId', id);
  return id;
}

export type DeviceKind = 'desktop' | 'phone' | 'tablet';
export function deviceKind(): DeviceKind {
  const ua = navigator.userAgent;
  const iPadOS = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
  if (/iPad|Tablet/.test(ua) || iPadOS || (/Android/.test(ua) && !/Mobile/.test(ua))) return 'tablet';
  if (/iPhone|iPod|Android.*Mobile|Mobile/.test(ua)) return 'phone';
  return 'desktop';
}

export function defaultDeviceLabel(): string {
  const saved = store('vs.deviceLabel');
  if (saved) return saved;
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android' : 'Tablet Android';
  return 'Ordenador';
}
export function saveDeviceLabel(label: string) { store('vs.deviceLabel', label); }

/** Device tokens obtained by joining a match with a code (no account needed). */
export function deviceToken(matchId: string): string | null { return store(`vs.token.${matchId}`); }
export function saveDeviceToken(matchId: string, token: string) { store(`vs.token.${matchId}`, token); }
export function clearDeviceToken(matchId: string) { try { localStorage.removeItem(`vs.token.${matchId}`); } catch { /* ignore */ } }
