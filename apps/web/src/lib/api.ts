export class ApiError extends Error {
  constructor(public status: number, message: string, public details?: any) {
    super(message);
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${url}`, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/auth/')) window.dispatchEvent(new Event('vs:unauthorized'));
    throw new ApiError(res.status, data?.error ?? `La solicitud falló (${res.status})`, data?.details);
  }
  return data as T;
}

export const api = {
  get: <T>(u: string) => request<T>('GET', u),
  post: <T>(u: string, b: unknown = {}) => request<T>('POST', u, b),
  patch: <T>(u: string, b: unknown) => request<T>('PATCH', u, b),
  put: <T>(u: string, b: unknown) => request<T>('PUT', u, b),
  del: <T>(u: string) => request<T>('DELETE', u),
};

export function qs(params: Record<string, string | undefined | null | false>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** Human-readable error text, including field-level validation details. */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (Array.isArray(e.details) && e.details.length && e.details[0]?.path !== undefined) {
      return `${e.message}: ${e.details.map((d: any) => d.message).join(' · ')}`;
    }
    return e.message;
  }
  return e instanceof TypeError ? 'Sin conexión con el servidor' : e instanceof Error ? e.message : 'Error inesperado';
}
