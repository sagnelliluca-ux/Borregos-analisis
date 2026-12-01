import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { BallMark } from '../components/ui';
import { defaultDeviceLabel, deviceId, deviceKind, saveDeviceLabel, saveDeviceToken } from '../lib/live/device';

/**
 * Join a live match from a phone or tablet. No account and no typing:
 * scanning the QR opens /join?code=…&k=… and joins immediately; otherwise the
 * 6-digit code is entered on a large keypad.
 */
export function JoinPage() {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const [code, setCode] = useState(params.get('code')?.replace(/\D/g, '').slice(0, 6) ?? '');
  const [label, setLabel] = useState(defaultDeviceLabel);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const autoTried = useRef(false);

  async function join(c: string, secret?: string | null) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/live/join', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: c, ...(secret ? { secret } : {}), deviceId: deviceId(), label, kind: deviceKind() === 'desktop' ? 'tablet' : deviceKind() }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(res.status === 404 ? 'Código no válido o caducado' : body.error ?? 'No se pudo conectar');
      saveDeviceToken(body.matchId, body.token);
      nav(`/scout/${body.matchId}`, { replace: true });
    } catch (e) {
      setError(e instanceof TypeError ? 'Sin conexión con el servidor. Comprueba que estás en la misma red Wi-Fi.' : (e as Error).message);
      setCode('');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    const c = params.get('code');
    if (!autoTried.current && c && /^\d{6}$/.test(c)) {
      autoTried.current = true;
      void join(c, params.get('k'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const press = (d: string) => {
    if (busy) return;
    const next = (code + d).slice(0, 6);
    setCode(next);
    setError(null);
    if (next.length === 6) void join(next);
  };

  return (
    <div className="scout">
      <div className="scout-center">
        <div className="brand" style={{ justifyContent: 'center', padding: 0 }}><BallMark /> VolleyScope</div>
        <h1>Conectar al partido</h1>
        <p className="dim" style={{ margin: 0 }}>Escanea el código QR de la pantalla principal o introduce el código de 6 cifras.</p>
        <div className="code-slots" aria-label="Código">
          {Array.from({ length: 6 }, (_, i) => <span key={i} className={code[i] ? 'filled' : ''}>{code[i] ?? ''}</span>)}
        </div>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        {busy && <div className="dim">Conectando…</div>}
        <div className="keypad">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => <button key={d} onClick={() => press(d)} disabled={busy}>{d}</button>)}
          <button onClick={() => setCode('')} disabled={busy} aria-label="Borrar todo" style={{ fontSize: 16 }}>Borrar</button>
          <button onClick={() => press('0')} disabled={busy}>0</button>
          <button onClick={() => setCode((c) => c.slice(0, -1))} disabled={busy} aria-label="Borrar último">⌫</button>
        </div>
        <button className="chip" style={{ alignSelf: 'center' }} onClick={() => {
          const v = window.prompt('Nombre de este dispositivo', label)?.trim();
          if (v) { setLabel(v.slice(0, 40)); saveDeviceLabel(v.slice(0, 40)); }
        }}>Este dispositivo: {label}</button>
      </div>
    </div>
  );
}
