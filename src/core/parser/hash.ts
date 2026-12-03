// 53-bit FNV-1a-style hash (two interleaved 32-bit lanes) so ids stay stable across re-imports.
export function stableHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
  }
  return ((h2 >>> 0) & 0x1fffff).toString(36).padStart(5, '0') + (h1 >>> 0).toString(36).padStart(7, '0');
}
