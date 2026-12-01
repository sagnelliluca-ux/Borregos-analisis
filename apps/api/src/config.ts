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
  host: process.env.HOST ?? '127.0.0.1',
  secureCookies: isProd,
  sessionDays: 14,
};
