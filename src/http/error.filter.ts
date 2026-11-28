import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, ServiceUnavailableException } from '@nestjs/common';
import { describeError, logEvent } from '../infrastructure/log';
import { correlationIdOf } from './correlation';
import { envelope, mapError } from './error-envelope';
import type { HttpRequest, HttpResponse } from './http-types';

/** Filtro global: todo erro sai no envelope de spec/03; 503 com `Retry-After: 1` (ADR-010). */
@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<HttpRequest>();
    const res = http.getResponse<HttpResponse>();
    if (res.headersSent) return;

    // /health/ready mantém o próprio corpo (relatório por dependência), sem envelope
    if (error instanceof ServiceUnavailableException && isReadinessReport(error.getResponse())) {
      res.status(503).json(error.getResponse());
      return;
    }

    const mapped = mapError(error);
    if (mapped.status >= 500 && mapped.status !== 503) {
      logEvent('error', 'http.error', { status: mapped.status, code: mapped.code, error: describeError(error) });
    } else if (mapped.status === 503) {
      logEvent('warn', 'http.error', { status: mapped.status, code: mapped.code, error: describeError(error) });
    }
    if (mapped.status === 503) res.setHeader('Retry-After', '1');
    // RFC 6750 (plano do G5, D1)
    if (mapped.status === 401) res.setHeader('WWW-Authenticate', 'Bearer realm="wagering"');
    res.status(mapped.status).json(envelope(mapped, correlationIdOf(req)));
  }
}

function isReadinessReport(body: unknown): boolean {
  return typeof body === 'object' && body !== null && 'checks' in body && !(body instanceof HttpException);
}
