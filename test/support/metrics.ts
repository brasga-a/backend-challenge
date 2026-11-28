/**
 * Leitura de `GET /metrics` (formato texto do Prometheus) para asserções por delta (plano do G6, passo 0).
 * Chave: `nome{label="valor",...}` com os labels em ordem alfabética; sem labels, só o nome.
 */
export type MetricSnapshot = Map<string, number>;

export function metricKey(name: string, labels: Record<string, string> = {}): string {
  const entries = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return name;
  return `${name}{${entries.map(([k, v]) => `${k}="${v}"`).join(',')}}`;
}

const LINE = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{(.*)\})?\s+(\S+)/;
const LABEL = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g;

export function parseMetrics(text: string): MetricSnapshot {
  const out: MetricSnapshot = new Map();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const match = LINE.exec(line);
    if (match === null) continue;
    const [, name, labelText, value] = match;
    if (name === undefined || value === undefined) continue;
    const labels: Record<string, string> = {};
    for (const m of (labelText ?? '').matchAll(LABEL)) {
      if (m[1] !== undefined && m[2] !== undefined) labels[m[1]] = m[2];
    }
    out.set(metricKey(name, labels), Number(value));
  }
  return out;
}

/** Valor da série; 0 quando a série ainda não existe (counter nunca incrementado). */
export function metricValue(snapshot: MetricSnapshot, name: string, labels: Record<string, string> = {}): number {
  return snapshot.get(metricKey(name, labels)) ?? 0;
}

/** Soma de todas as séries de um nome (qualquer label). */
export function metricSum(snapshot: MetricSnapshot, name: string): number {
  let total = 0;
  for (const [key, value] of snapshot) {
    if (key === name || key.startsWith(`${name}{`)) total += value;
  }
  return total;
}

export function metricDelta(before: MetricSnapshot, after: MetricSnapshot, name: string, labels: Record<string, string> = {}): number {
  return metricValue(after, name, labels) - metricValue(before, name, labels);
}

export async function readMetrics(baseUrl: string): Promise<MetricSnapshot> {
  const res = await fetch(`${baseUrl}/metrics`);
  if (res.status !== 200) throw new Error(`GET /metrics → ${res.status}`);
  return parseMetrics(await res.text());
}
