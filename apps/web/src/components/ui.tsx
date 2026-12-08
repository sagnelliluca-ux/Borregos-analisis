import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Position } from '@volleyscope/domain';
import { errorText } from '../lib/api';
import { BRAND, resolveLogos, type LogoSet } from '../lib/brand';
import { POSITION_ABBR_ES, POSITION_ES } from '../lib/i18n';

export function ErrorAlert({ error }: { error: unknown }) {
  if (!error) return null;
  return <div className="alert alert-error" role="alert">{errorText(error)}</div>;
}

export function PositionBadge({ position }: { position: Position }) {
  return <span className={`pos pos-${position}`} title={POSITION_ES[position]}>{POSITION_ABBR_ES[position]}</span>;
}

export function Jersey({ n, color }: { n: number; color: string }) {
  return <span className="jersey" style={{ background: color }}>{n}</span>;
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    const prev = document.activeElement as HTMLElement | null;
    return () => { window.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal panel" role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="panel-head">
          <h2>{title}</h2>
          <div className="spacer" />
          <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Cerrar"><Icon name="close" /></button>
        </div>
        <div className="panel-body">{children}</div>
      </div>
    </div>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

/** Counts up to a new value; respects reduced motion. Used for headline statistics. */
export function AnimatedNumber({ value, format = (n) => String(Math.round(n)) }: { value: number; format?: (n: number) => string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || from.current === value) { setShown(value); from.current = value; return; }
    const start = performance.now(), a = from.current, dur = 420;
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - start) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      setShown(a + (value - a) * e);
      if (k < 1) raf = requestAnimationFrame(tick); else from.current = value;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{format(shown)}</>;
}

export function StatTile({ label, value, hint, accent }: { label: string; value: ReactNode; hint?: string; accent?: boolean }) {
  return (
    <div className={`panel stat ${accent ? 'accent' : ''}`}>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      {hint && <span className="faint" style={{ fontSize: 12 }}>{hint}</span>}
    </div>
  );
}

export function Segmented<T extends string | number>({ value, options, onChange, label, testId }: {
  value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string; testId?: string;
}) {
  return (
    <div className="segmented" role="group" aria-label={label} data-testid={testId}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <span className="switch" style={disabled ? { opacity: 0.45 } : undefined}>
      <input type="checkbox" role="switch" aria-label={label} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span />
    </span>
  );
}

// ───────── Brand ─────────
let logoCache: LogoSet | null = null;
export function useLogos(): LogoSet | null {
  const [l, setL] = useState<LogoSet | null>(logoCache);
  useEffect(() => { if (!logoCache) resolveLogos().then((x) => { logoCache = x; setL(x); }); }, []);
  return l;
}

/**
 * The official logo, exactly as supplied in /brand/ (proportions preserved, never recoloured).
 * Clear space is built into the wrapper padding. Without a logo file, the product
 * name is set in type — the logo is never imitated.
 */
export function BrandLogo({ height = 40, onDark = false, withName = false, officialOnly = false }: { height?: number; onDark?: boolean; withName?: boolean; officialOnly?: boolean }) {
  const logos = useLogos();
  const src = logos ? (onDark ? logos.onDark ?? logos.main : logos.main) : null;
  if (src) {
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 14, padding: height * 0.15 }}>
        <img className="brand-logo" src={src} alt={BRAND.institution} style={{ height, width: 'auto' }} />
        {withName && <Wordmark />}
      </span>
    );
  }
  // Where the logo is a quiet signature (scoreboards, cards), show nothing rather than repeat the name.
  return officialOnly ? null : <Wordmark />;
}

export function Wordmark() {
  return <span className="wordmark" aria-label={BRAND.product}><b>Borregos</b><span>Performance · {BRAND.discipline}</span></span>;
}

/** Compact app mark for the navigation: the official logo if present, else a monogram tile. */
export function AppMark() {
  const logos = useLogos();
  if (logos?.main) return <img className="brand-logo" src={logos.main} alt={BRAND.institution} style={{ height: 34, width: 34 }} />;
  return <span className="brand-mark" aria-hidden>B</span>;
}

export function Splash({ label = 'Cargando' }: { label?: string }) {
  return (
    <div className="splash" role="status" aria-label={label}>
      <div className="splash-inner"><BrandLogo height={64} /><div className="splash-bar" /></div>
    </div>
  );
}

// ───────── Icons (original, 1.7px stroke, 24px grid) ─────────
const PATHS = {
  dashboard: 'M4 13h6V4H4zM14 20h6v-9h-6zM14 4v4h6V4zM4 20h6v-3H4z',
  teams: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.3a3.5 3.5 0 0 1 0 6.4M18.5 14.5a6.5 6.5 0 0 1 3 5.5',
  players: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 21a7.5 7.5 0 0 1 15 0',
  matches: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 3c-2.5 3-2.5 6 0 9s2.5 6 0 9M3.6 9.5c3.6-.6 6.4.4 8.4 2.5s4.8 3.1 8.4 2.5M5 18c1.5-3 4-5 7-6M19 6c-1.5 3-4 5-7 6',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  logout: 'M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l-5-5 5-5M5 12h11',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 1.5v2M12 20.5v2M4.6 4.6 6 6M18 18l1.4 1.4M1.5 12h2M20.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4',
  moon: 'M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11z',
  auto: 'M12 3a9 9 0 1 0 0 18zM12 3a9 9 0 0 1 0 18',
  close: 'M6 6l12 12M18 6 6 18',
  plus: 'M12 5v14M5 12h14',
  chevron: 'M9 6l6 6-6 6',
  live: 'M5 12a7 7 0 0 1 14 0M8.5 12a3.5 3.5 0 0 1 7 0M12 12v.01',
  qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM14 18h2M18 14h2',
  phone: 'M8 2.5h8a1.5 1.5 0 0 1 1.5 1.5v16a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 20V4A1.5 1.5 0 0 1 8 2.5zM11 18.5h2',
  tablet: 'M5.5 2.5h13A1.5 1.5 0 0 1 20 4v16a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 20V4a1.5 1.5 0 0 1 1.5-1.5zM11 18.5h2',
  calendar: 'M4 6.5A1.5 1.5 0 0 1 5.5 5h13A1.5 1.5 0 0 1 20 6.5v12a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5zM4 10h16M8 3v4M16 3v4',
  undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  sliders: 'M4 7h10M18 7h2M4 17h4M12 17h8M14 4v6M8 14v6',
  pulse: 'M3 12h4l3-7 4 14 3-7h4',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  video: 'M3.5 6.5A1.5 1.5 0 0 1 5 5h10a1.5 1.5 0 0 1 1.5 1.5v11A1.5 1.5 0 0 1 15 19H5a1.5 1.5 0 0 1-1.5-1.5zM16.5 10l4-2.5v9l-4-2.5',
  library: 'M4 4.5h4v15H4zM10 4.5h4v15h-4zM16 5.2l3.8-1 3.2 14.6-3.8 1z',
  record: 'M12 19a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  scan: 'M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M9 9h6v6H9z',
} as const;
export type IconName = keyof typeof PATHS;
export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg className="nav-icon" width={size} height={size} style={{ width: size, height: size }} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[name]} />
    </svg>
  );
}

// ───────── Page header (same layout on every list page) ─────────
/** Eyebrow = navigation group, large title, optional subtitle; actions aligned to the right. */
export function PageHeader({ eyebrow, crumbs, leading, title, subtitle, actions }: {
  eyebrow?: ReactNode; crumbs?: ReactNode; leading?: ReactNode; title: ReactNode; subtitle?: ReactNode; actions?: ReactNode;
}) {
  return (
    <div className="page-head">
      {leading}
      <div style={{ minWidth: 0 }}>
        {crumbs ? <div className="crumbs">{crumbs}</div> : eyebrow ? <div className="eyebrow">{eyebrow}</div> : null}
        <h1 className="large-title">{title}</h1>
        {subtitle && <p className="subtitle">{subtitle}</p>}
      </div>
      {actions && <><div className="spacer" /><div className="page-actions">{actions}</div></>}
    </div>
  );
}

// ───────── Row menu «⋯» (row actions grouped instead of repeated text buttons) ─────────
export interface RowMenuItem { label: string; onClick: () => void; danger?: boolean; hidden?: boolean }

export function RowMenu({ label, items }: { label: string; items: RowMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', out);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', out); document.removeEventListener('keydown', esc); };
  }, [open]);
  const shown = items.filter((i) => !i.hidden);
  if (!shown.length) return null;
  return (
    <div className="rowmenu" ref={ref}>
      <button type="button" className="btn btn-sm btn-ghost rowmenu-btn" aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen((x) => !x)}>⋯</button>
      {open && (
        <div className="rowmenu-list" role="menu">
          {shown.map((i) => (
            <button key={i.label} type="button" role="menuitem" className={i.danger ? 'danger' : ''} onClick={() => { setOpen(false); i.onClick(); }}>{i.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}
