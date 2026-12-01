import type { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { log } from './activity.js';

export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}
export const notFound = (what = 'Resource') => new HttpError(404, `${what}: no encontrado`);

/** Map validation, domain and Postgres constraint errors to clean HTTP responses. */
export function registerErrorHandler(app: FastifyInstance) {
  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: 'Datos no válidos',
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
        return reply.status(409).send({ error: 'Este registro está en uso por otros datos', constraint: err.constraint });
      case '23514': // check_violation
        return reply.status(400).send({ error: 'Valor fuera del rango permitido', constraint: err.constraint });
      case '22P02': // invalid_text_representation (e.g. bad uuid)
        return reply.status(400).send({ error: 'Identificador no válido' });
    }
    if (err.statusCode && err.statusCode < 500) {
      return reply.status(err.statusCode).send({ error: err.message });
    }
    req.log.error(err);
    log('error', 'http', `${req.method} ${req.url} → 500: ${err.message ?? err}`);
    return reply.status(500).send({ error: 'Error interno del servidor' });
  });
}

function uniqueMessage(constraint?: string): string {
  switch (constraint) {
    case 'users_email_key': return 'Ya existe una cuenta con este correo';
    case 'team_roster_jersey_uq': return 'Ese número de camiseta ya está en uso en esta plantilla';
    case 'team_roster_team_id_season_id_player_id_key': return 'El jugador ya está en esta plantilla';
    case 'team_roster_captain_uq': return 'Este equipo ya tiene capitán';
    case 'seasons_org_id_name_key': return 'Ya existe una temporada con ese nombre';
    default: return 'Valor duplicado';
  }
}
