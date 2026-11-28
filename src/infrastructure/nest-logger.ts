import type { LoggerService } from '@nestjs/common';
import { logEvent } from './log';

/** Adaptador do Logger do Nest para o pino (plano do G6, D1): mensagens internas do Nest também saem em JSON. */
export class PinoNestLogger implements LoggerService {
  log(message: unknown, ...rest: unknown[]): void {
    this.write('info', message, rest);
  }
  error(message: unknown, ...rest: unknown[]): void {
    // Nest: error(message, stack?, context?)
    const [stack, ...others] = rest;
    this.write('error', message, others, typeof stack === 'string' ? { stack } : {});
  }
  warn(message: unknown, ...rest: unknown[]): void {
    this.write('warn', message, rest);
  }
  debug(message: unknown, ...rest: unknown[]): void {
    this.write('debug', message, rest);
  }
  verbose(message: unknown, ...rest: unknown[]): void {
    this.write('debug', message, rest);
  }
  fatal(message: unknown, ...rest: unknown[]): void {
    this.write('error', message, rest);
  }

  private write(level: 'debug' | 'info' | 'warn' | 'error', message: unknown, rest: unknown[], extra: Record<string, unknown> = {}): void {
    const last = rest.at(-1);
    const component = typeof last === 'string' ? last : undefined;
    const text = message instanceof Error ? `${message.name}: ${message.message}` : String(message);
    logEvent(level, 'nest', { component, text, ...extra });
  }
}
