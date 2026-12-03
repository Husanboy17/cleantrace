// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { auditManifest, auditSourceFile, runAudit } from '../scripts/security-audit.mjs';

const manifest = JSON.parse(readFileSync(new URL('../public/manifest.json', import.meta.url), 'utf8')) as Record<string, unknown>;

describe('security audit', () => {
  it('finds no issues in the source tree and manifest', () => {
    const { filesScanned, findings } = runAudit();
    expect(filesScanned).toBeGreaterThan(20);
    expect(findings).toEqual([]);
  });

  it('flags unsafe DOM and code-evaluation APIs', () => {
    const rules = auditSourceFile('src/x.ts', 'el.innerHTML = s;\nconst f = new Function("x");\neval(code);\nsetTimeout("run()", 1);')
      .map((f) => f.detail);
    expect(rules).toEqual(['innerHTML', 'new Function', 'eval', 'string timer']);
    expect(auditSourceFile('src/x.vue', '<div v-html="raw"></div>')).toHaveLength(1);
  });

  it('ignores comments but not string contents', () => {
    expect(auditSourceFile('src/x.ts', '// never use innerHTML or eval()\n/* outerHTML */')).toEqual([]);
    expect(auditSourceFile('src/x.ts', "const u = 'https://evil.example/collect';")).toMatchObject([{ rule: 'external-url' }]);
    expect(auditSourceFile('src/x.ts', "const u = 'https://www.instagram.com/p/1/';")).toEqual([]);
  });

  it('flags network calls outside the selector registry and raw message listeners', () => {
    expect(auditSourceFile('src/content/x.ts', 'await fetch(url);')).toMatchObject([{ rule: 'network-call' }]);
    expect(auditSourceFile('src/shared/selectors/registry.ts', 'await fetch(url);')).toEqual([]);
    expect(auditSourceFile('src/x.ts', 'chrome.runtime.onMessage.addListener((m) => m);')).toMatchObject([{ rule: 'unvalidated-listener' }]);
  });

  it('flags hardcoded secrets', () => {
    expect(auditSourceFile('src/x.ts', "const apiKey = 'abcdefghijklmnop1234';")).toMatchObject([{ rule: 'secret' }]);
  });

  it('rejects manifest permission creep', () => {
    expect(auditManifest(manifest)).toEqual([]);
    const widened = { ...manifest, permissions: ['storage', 'cookies'], host_permissions: ['<all_urls>'], externally_connectable: { matches: ['*://*/*'] } };
    expect(auditManifest(widened).map((f) => f.detail)).toEqual([
      expect.stringContaining('unexpected permissions'),
      expect.stringContaining('unexpected host_permissions'),
      'externally_connectable must be absent',
    ]);
  });
});
