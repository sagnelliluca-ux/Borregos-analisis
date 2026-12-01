import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { fmtDateTime } from '../lib/i18n';
import { ErrorAlert, Segmented } from '../components/ui';

interface LogEntry { at: string; level: 'info' | 'warn' | 'error'; source: string; message: string }
interface SystemInfo {
  app: { name: string; version: string; startedAt: string; platform: string; dataDir: string | null; runtime: 'desktop' | 'server' };
  resources: {
    process: { cpuPercent: number; memoryBytes: number; virtualMemoryBytes: number; pid: number };
    system: { cpuPercent: number; cpuCount: number; totalMemoryBytes: number; usedMemoryBytes: number };
  };
  database: { ok: boolean; path: string; sizeBytes: number; walBytes: number; journalMode: string; integrity: string | null; counts: Record<string, number>; lastEventAt: string | null };
  services: { name: string; status: 'ok' | 'error' | 'off'; detail: string }[];
  network: { port: number | null; addresses: string[]; lanUrls: string[] };
  video: { status: string; message: string };
  devices: { matchId: string; matchName: string | null; deviceId: string; label: string; kind: string; connectedAt: string }[];
  errors: LogEntry[];
  activity: LogEntry[];
}

const MB = 1024 * 1024;
const fmtBytes = (n: number) => (n >= 1024 * MB ? `${(n / 1024 / MB).toFixed(1)} GB` : n >= MB ? `${(n / MB).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);
const HISTORY = 60; // 2 minutes at one sample every 2 s

function useVisible() {
  const [v, setV] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const on = () => setV(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return v;
}

export function SystemPage() {
  const visible = useVisible();
  const [level, setLevel] = useState<'all' | 'info' | 'warn' | 'error'>('all');
  const [check, setCheck] = useState(false);
  // Polls only while the page is on screen, so monitoring costs nothing when nobody is looking.
  const q = useQuery({
    queryKey: ['system', level, check],
    queryFn: () => api.get<SystemInfo>(`/system?${new URLSearchParams({ ...(level !== 'all' ? { level } : {}), ...(check ? { check: '1' } : {}) })}`),
    refetchInterval: visible ? 2000 : false,
    staleTime: 0,
  });
  const cpuHist = useRef<number[]>([]);
  const memHist = useRef<number[]>([]);
  const lastAt = useRef(0);
  const d = q.data;
  if (d && q.dataUpdatedAt !== lastAt.current) {
    lastAt.current = q.dataUpdatedAt;
    cpuHist.current = [...cpuHist.current, d.resources.process.cpuPercent].slice(-HISTORY);
    memHist.current = [...memHist.current, d.resources.process.memoryBytes / MB].slice(-HISTORY);
  }
  useEffect(() => { if (check && q.data?.database.integrity) setCheck(false); }, [check, q.data]);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Sistema</div>
          <h1 className="large-title">Centro de control</h1>
          <p className="subtitle">{d ? `${d.app.name} ${d.app.version} · ${d.app.runtime === 'desktop' ? 'aplicación de escritorio' : 'servidor'} · activo desde ${fmtDateTime(d.app.startedAt)}` : 'Estado del sistema en tiempo real'}</p>
        </div>
        <div className="spacer" />
        <span className={`sync-badge ${visible ? 'sync-connected' : 'sync-pending'}`}>{visible ? 'Actualizando cada 2 s' : 'En pausa'}</span>
      </div>
      <ErrorAlert error={q.error} />
      {!d ? <div className="grid grid-4">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton" style={{ height: 112 }} />)}</div> : (
        <>
          <div className="grid grid-4">
            <Tile label="CPU de la aplicación" value={`${d.resources.process.cpuPercent.toFixed(1)}%`} hint={`Equipo: ${d.resources.system.cpuPercent.toFixed(0)}% · ${d.resources.system.cpuCount} núcleos`} />
            <Tile label="RAM de la aplicación" value={fmtBytes(d.resources.process.memoryBytes)} hint={`Equipo: ${fmtBytes(d.resources.system.usedMemoryBytes)} de ${fmtBytes(d.resources.system.totalMemoryBytes)}`} />
            <Tile label="Dispositivos conectados" value={String(d.devices.length)} hint={d.network.lanUrls[0] ? `Red local: ${d.network.lanUrls[0]}` : 'Sin red local detectada'} />
            <Tile label="Errores recientes" value={String(d.errors.length)} hint={d.errors[0] ? `Último: ${fmtDateTime(d.errors[0].at)}` : 'Sin errores registrados'} accent={d.errors.length === 0} />
          </div>

          <div className="grid grid-2">
            <div className="panel"><div className="panel-head"><h2>CPU de la aplicación</h2><div className="spacer" /><span className="faint" style={{ fontSize: 12 }}>últimos 2 min</span></div>
              <div className="panel-body"><MiniLine values={cpuHist.current} format={(v) => `${v.toFixed(1)}%`} min={0} label="CPU de la aplicación" /></div></div>
            <div className="panel"><div className="panel-head"><h2>RAM de la aplicación</h2><div className="spacer" /><span className="faint" style={{ fontSize: 12 }}>últimos 2 min</span></div>
              <div className="panel-body"><MiniLine values={memHist.current} format={(v) => `${v.toFixed(1)} MB`} label="RAM de la aplicación" /></div></div>
          </div>

          <div className="grid grid-3">
            <div className="panel">
              <div className="panel-head"><h2>Servicios</h2></div>
              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 0 }}>
                {d.services.map((s) => (
                  <div key={s.name} style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }} data-testid="service">
                    <StatusDot status={s.status} />
                    <div style={{ minWidth: 0 }}><div style={{ fontWeight: 600, fontSize: 14 }}>{s.name}</div><div className="faint" style={{ fontSize: 12, wordBreak: 'break-all' }}>{s.detail}</div></div>
                  </div>
                ))}
              </div>
            </div>
            <div className="panel">
              <div className="panel-head"><h2>Base de datos</h2><div className="spacer" /><StatusDot status={d.database.ok ? 'ok' : 'error'} label={d.database.ok ? 'Operativa' : 'Error'} /></div>
              <div className="panel-body" style={{ paddingTop: 0, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 14 }}>
                <Row k="Tamaño" v={`${fmtBytes(d.database.sizeBytes)}${d.database.walBytes ? ` + diario ${fmtBytes(d.database.walBytes)}` : ''}`} />
                <Row k="Partidos" v={d.database.counts.matches} />
                <Row k="Eventos registrados" v={d.database.counts.events} />
                <Row k="Jugadores · equipos" v={`${d.database.counts.players ?? 0} · ${d.database.counts.teams ?? 0}`} />
                <Row k="Último evento" v={d.database.lastEventAt ? fmtDateTime(d.database.lastEventAt) : '—'} />
                <Row k="Integridad" v={d.database.integrity ?? 'Sin comprobar'} />
                <button className="btn btn-sm btn-tinted" style={{ alignSelf: 'flex-start', marginTop: 4 }} onClick={() => setCheck(true)} disabled={check}>{check ? 'Comprobando…' : 'Comprobar integridad'}</button>
                <div className="faint" style={{ fontSize: 12, wordBreak: 'break-all' }}>{d.database.path}</div>
              </div>
            </div>
            <div className="panel">
              <div className="panel-head"><h2>Red y video</h2></div>
              <div className="panel-body" style={{ paddingTop: 0, display: 'flex', flexDirection: 'column', gap: 10, fontSize: 14 }}>
                <div>
                  <div className="dim" style={{ fontSize: 13, marginBottom: 4 }}>Direcciones para móviles e iPad</div>
                  {d.network.lanUrls.length ? d.network.lanUrls.map((u) => <div key={u} className="num" style={{ fontWeight: 600 }}>{u}</div>) : <div className="faint">{d.network.addresses.join(', ') || 'Sin red local detectada'}</div>}
                </div>
                <hr className="divider" />
                <div style={{ display: 'flex', gap: 10 }}>
                  <StatusDot status={d.video.status === 'ok' ? 'ok' : d.video.status === 'error' ? 'error' : 'off'} />
                  <div><div style={{ fontWeight: 600 }}>Video</div><div className="faint" style={{ fontSize: 13 }}>{d.video.message}</div></div>
                </div>
                {d.app.dataDir && <><hr className="divider" /><div><div className="dim" style={{ fontSize: 13 }}>Carpeta de datos</div><div className="faint" style={{ fontSize: 12, wordBreak: 'break-all' }}>{d.app.dataDir}</div></div></>}
              </div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head"><h2>Dispositivos conectados</h2></div>
            {d.devices.length === 0 ? <div className="empty"><b>Ningún dispositivo conectado</b>Aparecerán aquí al abrir un partido en el móvil, el iPad o esta pantalla.</div> : (
              <div className="table-wrap"><table className="table">
                <thead><tr><th>Dispositivo</th><th>Tipo</th><th>Partido</th><th>Conectado desde</th></tr></thead>
                <tbody>{d.devices.map((x, i) => (
                  <tr key={`${x.deviceId}-${i}`}><td style={{ fontWeight: 600 }}>{x.label}</td><td>{x.kind === 'phone' ? 'Móvil' : x.kind === 'tablet' ? 'Tablet' : 'Ordenador'}</td>
                    <td className="dim">{x.matchName ?? x.matchId.slice(0, 8)}</td><td className="num dim">{fmtDateTime(x.connectedAt)}</td></tr>
                ))}</tbody>
              </table></div>
            )}
          </div>

          <div className="grid grid-3">
            <div className="panel">
              <div className="panel-head"><h2>Errores</h2></div>
              {d.errors.length === 0 ? <div className="empty"><b>Sin errores</b>Todo funciona con normalidad.</div> : (
                <div style={{ maxHeight: 360, overflow: 'auto' }}>{d.errors.map((e, i) => (
                  <div key={i} style={{ padding: '10px 24px', borderTop: '1px solid var(--border)', fontSize: 13 }}>
                    <div className="faint num" style={{ fontSize: 12 }}>{fmtDateTime(e.at)} · {e.source}</div><div style={{ color: 'var(--danger)' }}>{e.message}</div>
                  </div>
                ))}</div>
              )}
            </div>
            <div className="panel span-2">
              <div className="panel-head">
                <h2>Registro de actividad</h2><div className="spacer" />
                <Segmented label="Nivel" value={level} onChange={setLevel}
                  options={[{ value: 'all', label: 'Todo' }, { value: 'info', label: 'Info' }, { value: 'warn', label: 'Avisos' }, { value: 'error', label: 'Errores' }]} />
              </div>
              <div className="table-wrap" style={{ maxHeight: 360, overflow: 'auto' }}>
                <table className="table" data-testid="activity">
                  <thead><tr><th>Hora</th><th>Nivel</th><th>Origen</th><th>Mensaje</th></tr></thead>
                  <tbody>{d.activity.map((e, i) => (
                    <tr key={i}>
                      <td className="num dim" style={{ whiteSpace: 'nowrap', fontSize: 13 }}>{new Date(e.at).toLocaleTimeString('es-MX')}</td>
                      <td><span className={`badge ${e.level === 'error' ? 'badge-live' : e.level === 'warn' ? 'badge-warning' : ''}`}>{e.level === 'error' ? 'Error' : e.level === 'warn' ? 'Aviso' : 'Info'}</span></td>
                      <td className="dim" style={{ fontSize: 13 }}>{e.source}</td><td style={{ fontSize: 13 }}>{e.message}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Tile({ label, value, hint, accent }: { label: string; value: string; hint: string; accent?: boolean }) {
  return <div className={`panel stat ${accent ? 'accent' : ''}`}><span className="stat-label">{label}</span><span className="stat-value">{value}</span><span className="faint" style={{ fontSize: 12 }}>{hint}</span></div>;
}
function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}><span className="dim">{k}</span><b className="num" style={{ textAlign: 'right' }}>{v}</b></div>;
}
function StatusDot({ status, label }: { status: 'ok' | 'error' | 'off'; label?: string }) {
  const color = status === 'ok' ? 'var(--success)' : status === 'error' ? 'var(--danger)' : 'var(--text-faint)';
  const text = label ?? (status === 'ok' ? 'Operativo' : status === 'error' ? 'Error' : 'Inactivo');
  return <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: 3 }} title={text}><span style={{ width: 9, height: 9, borderRadius: '50%', background: color, flex: 'none' }} />{label && <span style={{ fontSize: 13, color }}>{label}</span>}<span className="sr-only">{text}</span></span>;
}

/** Single-series line with hover readout (one series: no legend; the panel title names it). */
function MiniLine({ values, format, min, label }: { values: number[]; format: (v: number) => string; min?: number; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.round(e!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  if (values.length < 2) return <div ref={box} className="faint" style={{ fontSize: 14, height: 140, display: 'grid', placeItems: 'center' }}>Recopilando datos…</div>;
  const H = 140, PL = 48, PT = 8, PB = 8;
  const lo = min ?? Math.min(...values) * 0.95, hi = Math.max(lo + 1, Math.max(...values) * 1.1);
  const x = (i: number) => PL + (i / (HISTORY - 1)) * (w - PL - 4);
  const y = (v: number) => PT + (1 - (v - lo) / (hi - lo)) * (H - PT - PB);
  const off = HISTORY - values.length;
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${x(i + off).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const hp = hover != null ? values[hover] : null;
  return (
    <div className="chart" ref={box} style={{ height: H }}>
      <svg viewBox={`0 0 ${w} ${H}`} style={{ height: H }} role="img" aria-label={`${label}: actual ${format(values[values.length - 1]!)}`}
        onPointerMove={(e) => { const r = box.current!.getBoundingClientRect(); const k = Math.round((((e.clientX - r.left) / r.width) * w - PL) / (w - PL - 4) * (HISTORY - 1)) - off; setHover(Math.max(0, Math.min(values.length - 1, k))); }}
        onPointerLeave={() => setHover(null)}>
        {[hi, (hi + lo) / 2, lo].map((t) => (
          <g key={t}><line className="grid-line" x1={PL} x2={w - 4} y1={y(t)} y2={y(t)} /><text className="axis-label" x={PL - 8} y={y(t) + 4} textAnchor="end">{format(t)}</text></g>
        ))}
        <path d={d} fill="none" stroke="var(--series-own)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {hp != null && <><line className="hover-line" x1={x(hover! + off)} x2={x(hover! + off)} y1={PT} y2={H - PB} /><circle cx={x(hover! + off)} cy={y(hp)} r={5} fill="var(--series-own)" stroke="var(--bg-elev)" strokeWidth={2} /></>}
      </svg>
      {hp != null && <div className="chart-tip" style={{ left: `${(x(hover! + off) / w) * 100}%`, top: `${(y(hp) / H) * 100}%` }}><b className="num">{format(hp)}</b><div className="faint" style={{ fontSize: 11 }}>hace {(values.length - 1 - hover!) * 2} s</div></div>}
    </div>
  );
}
