/**
 * Server clock. Devices' clocks drift (phones can be seconds off), so every event is stamped in
 * server time: skew is measured NTP-style (best of 5 round trips, half the round trip compensated)
 * and refreshed every 5 minutes. Works offline with the last known skew.
 */
let skewMs = 0;
let measuredAt = 0;
let inflight: Promise<void> | null = null;

async function sample(): Promise<{ skew: number; rtt: number } | null> {
  const t0 = Date.now();
  try {
    const r = await fetch('/api/time', { cache: 'no-store' });
    const t1 = Date.now();
    if (!r.ok) return null;
    const { now } = (await r.json()) as { now: number };
    return { skew: now - (t0 + (t1 - t0) / 2), rtt: t1 - t0 };
  } catch {
    return null;
  }
}

export function syncClock(): Promise<void> {
  inflight ??= (async () => {
    const samples: { skew: number; rtt: number }[] = [];
    for (let i = 0; i < 5; i++) { const s = await sample(); if (s) samples.push(s); }
    if (samples.length) {
      samples.sort((a, b) => a.rtt - b.rtt);
      skewMs = Math.round(samples[0]!.skew);
      measuredAt = Date.now();
    }
  })().finally(() => { inflight = null; });
  return inflight;
}

/** Current time in the server's clock (ms since epoch). */
export function serverNow(): number {
  if (Date.now() - measuredAt > 5 * 60_000) void syncClock();
  return Date.now() + skewMs;
}
export function clockSkewMs() { return skewMs; }
