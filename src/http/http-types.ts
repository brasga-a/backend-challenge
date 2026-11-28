/** Formas mínimas do request/response do Express usadas aqui (o projeto não depende de @types/express). */
export interface HttpRequest {
  headers: Record<string, string | string[] | undefined>;
  correlationId?: string;
}

export interface HttpResponse {
  headersSent?: boolean;
  setHeader(name: string, value: string): void;
  status(code: number): HttpResponse;
  json(body: unknown): void;
  send(body: string): void;
}

export function headerValue(req: HttpRequest, name: string): string | undefined {
  const raw = req.headers[name.toLowerCase()];
  return Array.isArray(raw) ? raw[0] : raw;
}
