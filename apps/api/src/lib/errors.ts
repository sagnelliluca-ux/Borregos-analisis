import type { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';

export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}
export const notFound = (what = 'Resource') => new HttpError(404, `${what} not found`);

/** Map validation, domain and Postgres constraint errors to clean HTTP responses. */
export function registerErrorHandler(app: FastifyInstance) {
  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: 'Invalid input',
        details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    if (err instanceof HttpError) {
      return reply.status(err.status).send({ error: err.message, details: err.details });
    }
    switch (err.code) {
      case '23505': // unique_violation
        return reply.status(409).send({ error: uniqueMessage(err.constraint), constraint: err.constraint });
      case '23503': // foreign_key_violation
        return reply.status(409).send({ error: 'This record is referenced by other data', constraint: err.constraint });
      case '23514': // check_violation
        return reply.status(400).send({ error: 'Value out of allowed range', constraint: err.constraint });
      case '22P02': // invalid_text_representation (e.g. bad uuid)
        return reply.status(400).send({ error: 'Malformed identifier' });
    }
    if (err.statusCode && err.statusCode < 500) {
      return reply.status(err.statusCode).send({ error: err.message });
    }
    req.log.error(err);
    return reply.status(500).send({ error: 'Internal server error' });
  });
}

function uniqueMessage(constraint?: string): string {
  switch (constraint) {
    case 'users_email_key': return 'An account with this email already exists';
    case 'team_roster_jersey_uq': return 'That jersey number is already taken on this roster';
    case 'team_roster_team_id_season_id_player_id_key': return 'Player is already on this roster';
    case 'team_roster_captain_uq': return 'This team already has a captain';
    case 'seasons_org_id_name_key': return 'A season with this name already exists';
    default: return 'Duplicate value';
  }
}
