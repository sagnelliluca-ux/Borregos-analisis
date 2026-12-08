import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { errorText } from '../../lib/api';
import { hintOf, isActive, visionApi, type Job } from '../../lib/vision';

/** Error with its «what to do» line (the vision module always says how to fix what it can). */
export function VisionAlert({ error }: { error: unknown }) {
  if (!error) return null;
  const hint = hintOf(error);
  return (
    <div className="alert alert-error" role="alert">
      <b>{errorText(error)}</b>
      {hint && <div className="vision-hint">{hint}</div>}
    </div>
  );
}

export function Progress({ value, label }: { value: number | null | undefined; label?: string }) {
  const pct = Math.round(Math.max(0, Math.min(1, value ?? 0)) * 100);
  return (
    <div className="vprogress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={label ?? 'Progreso'}>
      <div className="vprogress-fill" style={{ width: `${pct}%` }} />
    </div>
  );
}

const STATUS_BADGE: Record<Job['status'], [string, string]> = {
  queued: ['En cola', ''], running: ['En curso', 'badge-accent'], done: ['Terminado', 'badge-success'],
  error: ['Error', 'badge-live'], canceled: ['Cancelado', 'badge-warning'], interrupted: ['Interrumpido', 'badge-warning'],
};
export function JobBadge({ status }: { status: Job['status'] }) {
  const [label, cls] = STATUS_BADGE[status];
  return <span className={`badge ${cls}`}>{label}</span>;
}

/** Jobs list, polled while something is queued or running. */
export function useJobs() {
  return useQuery({ queryKey: ['vision-jobs'], queryFn: visionApi.jobs,
    refetchInterval: (q) => (q.state.data?.jobs.some(isActive) ? 1500 : 10000) });
}

/** Follows one job until it ends, then refreshes what it changed. */
export function useJobWatch(jobId: string | null, invalidate: string[][]) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['vision-job', jobId], queryFn: () => visionApi.job(jobId!), enabled: !!jobId,
    refetchInterval: (s) => (s.state.data && !isActive(s.state.data.job) ? false : 1500) });
  const done = q.data && !isActive(q.data.job);
  const [seen, setSeen] = useState<string | null>(null);
  useEffect(() => {
    if (done && jobId && seen !== jobId) {
      setSeen(jobId);
      for (const k of invalidate) void qc.invalidateQueries({ queryKey: k });
      void qc.invalidateQueries({ queryKey: ['vision-jobs'] });
      void qc.invalidateQueries({ queryKey: ['vision-status'] });
    }
  }, [done, jobId, seen]); // eslint-disable-line react-hooks/exhaustive-deps
  return q.data?.job ?? null;
}

/** One-line job status (message + bar) for extraction, import, pre-labelling, downloads. */
export function JobLine({ job, onCancel }: { job: Job | null; onCancel?: () => void }) {
  if (!job) return null;
  return (
    <div className="job-line" data-testid={`job-${job.kind}`}>
      <div className="job-line-top">
        <JobBadge status={job.status} />
        <span className="job-line-msg">{job.status === 'error' ? job.error?.message : job.progress?.message ?? job.title}</span>
        {isActive(job) && onCancel && <button className="btn btn-ghost btn-sm" onClick={onCancel}>Cancelar</button>}
      </div>
      {isActive(job) && <Progress value={job.progress?.pct} label={job.title} />}
      {job.status === 'error' && job.error?.hint && <div className="vision-hint">{job.error.hint}</div>}
    </div>
  );
}
