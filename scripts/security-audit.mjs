#!/usr/bin/env node
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const FORBIDDEN_APIS = [
  [/\binnerHTML\b/, 'innerHTML'],
  [/\bouterHTML\b/, 'outerHTML'],
  [/\binsertAdjacentHTML\b/, 'insertAdjacentHTML'],
  [/\bv-html\b/, 'v-html'],
  [/(^|[^.\w])eval\s*\(/, 'eval'],
  [/\bnew\s+Function\s*\(/, 'new Function'],
  [/\bdocument\.write(ln)?\s*\(/, 'document.write'],
  [/\bset(Timeout|Interval)\s*\(\s*['"`]/, 'string timer'],
];

const SECRET_PATTERNS = [
  [/(api[_-]?key|secret|token|password)\s*[:=]\s*['"`][^'"`\s]{12,}['"`]/i, 'hardcoded credential'],
  [/\b(AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{36}|sk-[A-Za-z0-9]{20,})\b/, 'access key'],
];

const URL_RE = /https?:\/\/[^\s'"`)<>]+/g;
const ALLOWED_URL = /^https:\/\/(www\.)?instagram\.com(\/|$)|^https:\/\/\$\{/;
/** The only module allowed to call fetch: the opt-in, schema-validated selector refresh. */
const FETCH_ALLOWLIST = new Set(['src/shared/selectors/registry.ts']);
const ON_MESSAGE_ALLOWLIST = new Set(['src/shared/messaging/client.ts']);

const EXPECTED_PERMISSIONS = ['alarms', 'sidePanel', 'storage', 'tabs'];
const EXPECTED_HOSTS = ['https://www.instagram.com/*'];
const EXPECTED_CSP = "script-src 'self'; object-src 'self'";

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

/** Removes comments so prose like "never use eval" does not trip the scanner; string contents stay. */
export function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1').replace(/<!--[\s\S]*?-->/g, '');
}

export function auditSourceFile(path, source) {
  const findings = [];
  const code = stripComments(source);
  const lines = code.split('\n');
  lines.forEach((line, i) => {
    const at = `${path}:${i + 1}`;
    for (const [re, label] of FORBIDDEN_APIS) if (re.test(line)) findings.push({ rule: 'forbidden-api', detail: label, at });
    for (const [re, label] of SECRET_PATTERNS) if (re.test(line)) findings.push({ rule: 'secret', detail: label, at });
    for (const url of line.match(URL_RE) ?? []) {
      if (!ALLOWED_URL.test(url)) findings.push({ rule: 'external-url', detail: url, at });
    }
    if (/\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bsendBeacon\b/.test(line) && !FETCH_ALLOWLIST.has(path)) {
      findings.push({ rule: 'network-call', detail: line.trim().slice(0, 80), at });
    }
    if (/chrome\.runtime\.onMessage(External)?\.addListener\(/.test(line)) {
      const window = lines.slice(i, i + 3).join(' ');
      if (!ON_MESSAGE_ALLOWLIST.has(path) && !/createRequestListener\(/.test(window)) {
        findings.push({ rule: 'unvalidated-listener', detail: 'onMessage listener without createRequestListener', at });
      }
    }
  });
  return findings;
}

export function auditManifest(manifest) {
  const findings = [];
  const at = 'public/manifest.json';
  const same = (a = [], b = []) => [...a].sort().join() === [...b].sort().join();
  if (manifest.manifest_version !== 3) findings.push({ rule: 'manifest', detail: 'manifest_version must be 3', at });
  if (!same(manifest.permissions, EXPECTED_PERMISSIONS)) findings.push({ rule: 'manifest', detail: `unexpected permissions: ${manifest.permissions}`, at });
  if (!same(manifest.host_permissions, EXPECTED_HOSTS)) findings.push({ rule: 'manifest', detail: `unexpected host_permissions: ${manifest.host_permissions}`, at });
  if (manifest.optional_permissions?.length || manifest.optional_host_permissions?.length) findings.push({ rule: 'manifest', detail: 'optional permissions present', at });
  if (manifest.content_security_policy?.extension_pages !== EXPECTED_CSP) findings.push({ rule: 'manifest', detail: 'extension_pages CSP must be strict', at });
  if (manifest.externally_connectable) findings.push({ rule: 'manifest', detail: 'externally_connectable must be absent', at });
  if (manifest.web_accessible_resources) findings.push({ rule: 'manifest', detail: 'web_accessible_resources must be absent', at });
  for (const cs of manifest.content_scripts ?? []) {
    if (!same(cs.matches, EXPECTED_HOSTS)) findings.push({ rule: 'manifest', detail: `content script matches ${cs.matches}`, at });
  }
  return findings;
}

export function runAudit(root = ROOT) {
  const files = walk(join(root, 'src')).filter((p) => /\.(ts|vue|js|mjs|html|json)$/.test(p));
  const findings = files.flatMap((file) => auditSourceFile(relative(root, file).split(sep).join('/'), readFileSync(file, 'utf8')));
  findings.push(...auditManifest(JSON.parse(readFileSync(join(root, 'public/manifest.json'), 'utf8'))));
  return { filesScanned: files.length, findings };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { filesScanned, findings } = runAudit();
  for (const f of findings) console.error(`✗ [${f.rule}] ${f.detail} (${f.at})`);
  console.log(`${findings.length === 0 ? '✓' : '✗'} security audit: ${filesScanned} files scanned, ${findings.length} finding(s)`);
  process.exit(findings.length === 0 ? 0 : 1);
}
