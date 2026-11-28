import type { Clock, IdGenerator } from '../shared/ports';

/** UUID v7 (ordenável por tempo): bom para índices B-tree e para ordenar a outbox. */
export class UuidV7Generator implements IdGenerator {
  next(): string {
    return Bun.randomUUIDv7();
  }
}

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}
