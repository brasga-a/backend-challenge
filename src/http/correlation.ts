import { runWithLogContext } from '../infrastructure/log-context';
import { headerValue, type HttpRequest, type HttpResponse } from './http-types';

export const CORRELATION_HEADER = 'X-Correlation-Id';
/** Aceita só ids "seguros" para ecoar em header e log; fora disso gera um novo (design/03). */
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/** `X-Correlation-Id` propagado, gerado (uuid v7) se ausente ou inválido, devolvido na resposta (spec/03). */
export function correlationMiddleware(req: HttpRequest, res: HttpResponse, next: () => void): void {
  const incoming = headerValue(req, CORRELATION_HEADER);
  const id = incoming !== undefined && SAFE_ID.test(incoming) ? incoming : Bun.randomUUIDv7();
  req.correlationId = id;
  res.setHeader(CORRELATION_HEADER, id);
  // todo log deste request herda o correlationId (design/03; plano do G6, passo 1)
  runWithLogContext({ correlationId: id }, next);
}

export function correlationIdOf(req: HttpRequest): string {
  return req.correlationId ?? Bun.randomUUIDv7();
}
