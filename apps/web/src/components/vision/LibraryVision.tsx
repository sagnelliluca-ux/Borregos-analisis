import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { libraryApi, visionApi, type AnalysisStatus } from '../../lib/vision';

/** Vision module available (installed or running)? The Videoteca only shows its column then. */
export function useVisionReady() {
  const q = useQuery({ queryKey: ['vision-module'], queryFn: visionApi.module, staleTime: 15_000, retry: false });
  return !!q.data?.available;
}

/** Analysis status of the listed Videoteca videos (polled while something is queued or running). */
export function useLibraryAnalyses(ids: string[], enabled: boolean) {
  const key = ids.slice().sort().join(',');
  return useQuery({
    queryKey: ['vision-analyses', key], queryFn: () => libraryApi.analyses(ids), enabled: enabled && ids.length > 0, retry: 1,
    refetchInterval: (q) => (Object.values(q.state.data?.analyses ?? {}).some((a) => a.state === 'queued' || a.state === 'running') ? 2000 : 20000),
  });
}

const LABEL: Record<AnalysisStatus['state'], string> = {
  none: 'Sin analizar', queued: 'En cola', running: 'Analizando', done: 'Analizado', stale: 'Desactualizado', error: 'Error',
};

/** Status badge + Analizar / Reanalizar / Ver detecciones for one video row. `blocked`: why it cannot be analysed now
 * (the ball or player model of the stack is not downloaded). */
export function AnalysisCell({ videoId, label, status, analyzable, canEdit, onError, blocked = null }: {
  videoId: string; label: string; status: AnalysisStatus | undefined; analyzable: boolean; canEdit: boolean; onError: (e: unknown) => void; blocked?: string | null;
}) {
  const qc = useQueryClient();
  if (!analyzable) return <span className="faint" title="Los enlaces externos no tienen archivo en esta computadora">—</span>;
  if (!status) return <span className="skeleton" style={{ display: 'inline-block', width: 90, height: 18 }} />;
  const start = async () => {
    try { await libraryApi.analyze(videoId, label); void qc.invalidateQueries({ queryKey: ['vision-analyses'] }); } catch (e) { onError(e); }
  };
  const s = status.state;
  const cls = s === 'done' ? 'badge-success' : s === 'stale' ? 'badge-warning' : s === 'running' || s === 'queued' ? 'badge-accent' : s === 'error' ? 'badge-live' : '';
  const pct = s === 'running' && status.progress?.pct != null ? ` ${Math.round(status.progress.pct * 100)} %` : '';
  const title = s === 'done' || s === 'stale' ? `volleyball_analytics${status.ballDetectedPct != null ? ` · balón en ${status.ballDetectedPct} % de los fotogramas` : ''}${status.gameState ? ' · con estado de juego' : ' · sin estado de juego'}${s === 'stale' ? ' · los modelos cambiaron desde este análisis (o es de antes del cambio)' : ''}`
    : s === 'error' ? status.error?.message ?? '' : status.progress?.message ?? '';
  return (
    <span className="analysis-cell" data-testid="analysis-cell" data-state={s}>
      <span className={`badge ${cls}`} title={title}>{LABEL[s]}{pct}</span>
      {(s === 'done' || s === 'stale') && <Link className="btn btn-sm btn-ghost" to={`/videos/${videoId}/vision`} data-testid="open-vision">Ver detecciones</Link>}
      {canEdit && (s === 'none' || s === 'error') && <button className="btn btn-sm btn-tinted" onClick={start} disabled={!!blocked} title={blocked ?? undefined} data-testid="analyze">{s === 'error' ? 'Reintentar' : 'Analizar'}</button>}
      {canEdit && s === 'stale' && <button className="btn btn-sm btn-tinted" onClick={start} disabled={!!blocked} title={blocked ?? undefined} data-testid="reanalyze">Reanalizar</button>}
      {s === 'error' && status.error && <AnalysisError error={status.error} jobId={status.jobId ?? null} />}
      {canEdit && (s === 'queued' || s === 'running') && status.jobId && (
        <button className="btn btn-sm btn-ghost" onClick={async () => { try { await visionApi.cancel(status.jobId!); void qc.invalidateQueries({ queryKey: ['vision-analyses'] }); } catch (e) { onError(e); } }}>Cancelar</button>
      )}
    </span>
  );
}

/**
 * Why the analysis failed, in sight (not only in a tooltip): the message, what to do, and the technical detail of the
 * failure with «Copiar» so it can be sent as it is.
 */
export function AnalysisError({ error, jobId }: { error: { code?: string; message: string; hint: string | null }; jobId: string | null }) {
  const [open, setOpen] = useState(false);
  const [log, setLog] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (next && log === null && jobId) {
      try { setLog(await visionApi.jobLog(jobId)); } catch { setLog(''); }
    }
  };
  const text = [error.message, error.hint, error.code ? `Código: ${error.code}` : null, jobId ? `Trabajo: ${jobId}` : null, log || null].filter(Boolean).join('\n');
  return (
    <span className="analysis-error" data-testid="analysis-error">
      <span className="analysis-error-msg">{error.message}</span>
      <button type="button" className="link" onClick={() => void toggle()} aria-expanded={open} data-testid="analysis-error-more">{open ? 'Ocultar detalle' : 'Ver detalle'}</button>
      {open && (
        <span className="analysis-error-detail" data-testid="analysis-error-detail">
          {error.hint && <span className="analysis-error-hint">{error.hint}</span>}
          {error.code && <span className="faint">Código: {error.code}</span>}
          {log ? <pre className="analysis-error-log">{log}</pre> : log === '' && <span className="faint">Sin detalle técnico (es un error conocido: el mensaje de arriba dice qué hacer).</span>}
          <button type="button" className="btn btn-sm btn-ghost" onClick={async () => { try { await navigator.clipboard.writeText(text); setCopied(true); } catch { setCopied(false); } }}>
            {copied ? 'Copiado ✓' : 'Copiar'}</button>
        </span>
      )}
    </span>
  );
}

/** «Analizar seleccionados»: queued one after the other, in the order shown. */
export async function analyzeMany(items: { id: string; label: string }[]) {
  for (const it of items) await libraryApi.analyze(it.id, it.label);
}
