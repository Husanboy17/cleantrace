const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

// Meta exports write each UTF-8 byte as its own \u00XX code point. A string is treated as
// mojibake only when every code point fits in one byte, at least one is non-ASCII, and the
// byte sequence is valid UTF-8; otherwise it is returned untouched, so real Latin-1 text
// like "café" (invalid as UTF-8 bytes) and already-correct Unicode survive.
export function decodeMojibake(value: string): string {
  let hasHighByte = false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code > 0xff) return value;
    if (code >= 0x80) hasHighByte = true;
  }
  if (!hasHighByte) return value;

  const bytes = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) bytes[i] = value.charCodeAt(i);
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return value;
  }
}

export function decodeMojibakeDeep<T>(input: T): T {
  if (typeof input === 'string') return decodeMojibake(input) as T;
  if (Array.isArray(input)) return input.map((item: unknown) => decodeMojibakeDeep(item)) as T;
  if (input !== null && typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(input as Record<string, unknown>)) {
      out[decodeMojibake(key)] = decodeMojibakeDeep(val);
    }
    return out as T;
  }
  return input;
}
