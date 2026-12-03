#!/usr/bin/env node
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(ROOT, 'dist');
const RELEASE = join(ROOT, 'release');
const EXCLUDED = [/\.map$/, /(^|\/)\.DS_Store$/, /(^|\/)\.vite\//];

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

function fail(message) {
  console.error(`✗ package: ${message}`);
  process.exit(1);
}

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
let manifest;
try {
  manifest = JSON.parse(readFileSync(join(DIST, 'manifest.json'), 'utf8'));
} catch {
  fail('dist/manifest.json missing, run npm run build first');
}
if (manifest.version !== pkg.version) fail(`manifest version ${manifest.version} != package.json ${pkg.version}`);

const files = walk(DIST)
  .map((path) => relative(DIST, path).split(sep).join('/'))
  .filter((path) => !EXCLUDED.some((re) => re.test(path)))
  .sort();

for (const required of ['manifest.json', manifest.background?.service_worker, manifest.side_panel?.default_path, ...(manifest.content_scripts ?? []).flatMap((cs) => cs.js)]) {
  if (required && !files.includes(required)) fail(`dist is missing ${required}`);
}

const zip = new JSZip();
const fixedDate = new Date('2026-01-01T00:00:00Z');
for (const path of files) zip.file(path, readFileSync(join(DIST, path)), { date: fixedDate });

const archive = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
mkdirSync(RELEASE, { recursive: true });
const out = join(RELEASE, `cleantrace-v${pkg.version}.zip`);
writeFileSync(out, archive);
console.log(`✓ package: ${relative(ROOT, out)} (${files.length} files, ${(archive.length / 1024).toFixed(1)} KiB)`);
