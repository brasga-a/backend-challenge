/** Gera identificadores únicos (UUID v7 na infraestrutura; sequencial nos testes). */
export interface IdGenerator {
  next(): string;
}

export interface Clock {
  now(): Date;
}
