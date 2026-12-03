function required(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === '') throw new Error(`Missing environment variable ${name}`);
  return v;
}

const isProd = process.env.NODE_ENV === 'production';

export const config = {
  databaseUrl: required('DATABASE_URL', 'postgres://volleyscope:volleyscope@localhost:5432/volleyscope'),
  // In production a real secret is mandatory; in development a fixed one keeps sessions across restarts.
  jwtSecret: required('JWT_SECRET', isProd ? undefined : 'dev-only-secret-change-me-dev-only-secret'),
  port: Number(process.env.PORT ?? 4000),
  // 0.0.0.0 so phones and tablets on the venue network can reach this computer.
  host: process.env.HOST ?? '0.0.0.0',
  secureCookies: isProd,
  // HTTPS for phone cameras on the LAN (0 disables it).
  httpsPort: Number(process.env.HTTPS_PORT ?? 4443),
  sessionDays: 14,
};

/** Values known only once the server is running (e.g. the HTTPS port actually bound). */
export const runtime: { httpsPort: number | null } = { httpsPort: null };
