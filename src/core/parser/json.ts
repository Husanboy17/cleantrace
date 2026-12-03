export type JsonRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function toMillis(seconds: number | null, millis: number | null = null): number | null {
  if (millis !== null) return Math.round(millis);
  if (seconds === null) return null;
  return seconds > 1e12 ? Math.round(seconds) : Math.round(seconds * 1000);
}

export function entriesOf(json: unknown, preferredKeys: readonly string[]): unknown[] {
  if (Array.isArray(json)) return json;
  if (!isRecord(json)) return [];
  for (const key of preferredKeys) {
    const value = json[key];
    if (Array.isArray(value)) return value;
  }
  for (const value of Object.values(json)) {
    if (Array.isArray(value)) return value;
  }
  return [];
}

export interface LabeledValue {
  label: string;
  value: string | null;
  href: string | null;
  timestamp: number | null;
}

// Covers both the classic `string_map_data: { Label: { value, href, timestamp } }` shape and the
// newer `label_values: [{ label, value, href }]` / nested `dict` shapes.
export function collectLabeledValues(node: unknown, out: LabeledValue[] = [], depth = 0): LabeledValue[] {
  if (depth > 8) return out;
  if (Array.isArray(node)) {
    for (const item of node) collectLabeledValues(item, out, depth + 1);
    return out;
  }
  if (!isRecord(node)) return out;

  const label = str(node.label) ?? str(node.title);
  if (label && ('value' in node || 'href' in node)) {
    out.push({ label, value: str(node.value), href: str(node.href), timestamp: num(node.timestamp) });
  }
  const smd = node.string_map_data;
  if (isRecord(smd)) {
    for (const [key, entry] of Object.entries(smd)) {
      if (isRecord(entry)) {
        out.push({ label: key, value: str(entry.value), href: str(entry.href), timestamp: num(entry.timestamp) });
      }
    }
  }
  for (const [key, value] of Object.entries(node)) {
    if (key !== 'string_map_data' && typeof value === 'object' && value !== null) {
      collectLabeledValues(value, out, depth + 1);
    }
  }
  return out;
}

export function findLabel(values: readonly LabeledValue[], labels: readonly string[]): LabeledValue | undefined {
  const wanted = labels.map((l) => l.toLowerCase());
  return values.find((v) => wanted.includes(v.label.toLowerCase()));
}

export function collectHrefs(node: unknown, out: Set<string> = new Set(), depth = 0): Set<string> {
  if (depth > 8) return out;
  if (Array.isArray(node)) {
    for (const item of node) collectHrefs(item, out, depth + 1);
  } else if (isRecord(node)) {
    for (const [key, value] of Object.entries(node)) {
      if ((key === 'href' || key === 'link') && typeof value === 'string' && /instagram\.com/i.test(value)) out.add(value);
      else if (typeof value === 'object' && value !== null) collectHrefs(value, out, depth + 1);
    }
  }
  return out;
}

export function findTimestamp(node: unknown, depth = 0): number | null {
  if (depth > 8) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const ts = findTimestamp(item, depth + 1);
      if (ts !== null) return ts;
    }
    return null;
  }
  if (!isRecord(node)) return null;
  const direct = toMillis(num(node.timestamp), num(node.timestamp_ms));
  if (direct !== null) return direct;
  for (const value of Object.values(node)) {
    if (typeof value === 'object' && value !== null) {
      const ts = findTimestamp(value, depth + 1);
      if (ts !== null) return ts;
    }
  }
  return null;
}
