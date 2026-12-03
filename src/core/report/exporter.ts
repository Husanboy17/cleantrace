import type { TraceItem } from '@/core/parser/types';
import { isLiveItem } from '@/core/engine/liveItems';
import { translate, type UiLocale, type MessageKey } from '@/shared/i18n';

export const UTF8_BOM = '﻿';
const ALREADY_GONE_REASON = 'Already deleted or unavailable';
export const EXCLUDED_BY_USER_REASON = 'Excluded by user';

export interface ReportSummary {
  cleaned: number;
  unavailable: number;
  failedOrSkipped: number;
  total: number;
}

export interface ReportData {
  jobId: string;
  targetUsernames: string[];
  items: readonly TraceItem[];
  generatedAt: number;
  liveRemoved?: number;
}

export function summarize(items: readonly TraceItem[], liveRemoved = 0): ReportSummary {
  const summary: ReportSummary = { cleaned: liveRemoved, unavailable: 0, failedOrSkipped: 0, total: 0 };
  for (const item of items) {
    if (isLiveItem(item) && item.status !== 'failed') continue;
    if (item.status === 'skipped' && item.errorReason === EXCLUDED_BY_USER_REASON) continue;
    summary.total++;
    if (item.status === 'cleaned') summary.cleaned++;
    else if (item.status === 'skipped' && item.errorReason === ALREADY_GONE_REASON) summary.unavailable++;
    else if (item.status === 'failed' || item.status === 'skipped') summary.failedOrSkipped++;
  }
  return summary;
}

// Cells starting with = + - @ (or tab/CR) are executed as formulas by Excel/Sheets; prefixing a quote neutralises them.
export function escapeCsvCell(value: string | number | null | undefined): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function isoDate(ms: number | null): string {
  return ms === null ? '' : new Date(ms).toISOString();
}

export function buildCsv(items: readonly TraceItem[], locale: UiLocale): string {
  const t = (key: MessageKey): string => translate(locale, key);
  const header = [
    t('report.colCategory'),
    t('report.colTarget'),
    t('report.colStatus'),
    t('report.colDate'),
    t('report.colLink'),
    'Thread',
    t('report.colPreview'),
    t('report.colReason'),
  ];
  const rows = items.map((item) => [
    t(`category.${item.category}` as MessageKey),
    // Plain handle: a leading "@" would be neutralised as a formula prefix in spreadsheets.
    item.targetUsername,
    t(`status.${item.status}` as MessageKey),
    isoDate(item.timestamp),
    item.sourceUrl ?? '',
    item.threadTitle ?? '',
    item.previewText,
    item.errorReason ?? '',
  ]);
  return UTF8_BOM + [header, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\r\n') + '\r\n';
}

export function escapeHtml(value: string | number | null | undefined): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHref(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && /(^|\.)instagram\.com$/i.test(parsed.hostname) ? parsed.href : null;
  } catch {
    return null;
  }
}

/** Self-contained print view: every dynamic value is HTML-escaped and links are limited to https instagram.com. */
export function buildHtmlReport(data: ReportData, locale: UiLocale): string {
  const t = (key: MessageKey, params?: Record<string, string | number>): string => escapeHtml(translate(locale, key, params));
  const summary = summarize(data.items, data.liveRemoved);
  const date = new Date(data.generatedAt).toLocaleString(locale === 'uz' ? 'uz-Latn' : locale);

  const rows = data.items
    .map((item) => {
      const href = safeHref(item.sourceUrl);
      const link = href ? `<a href="${escapeHtml(href)}" rel="noreferrer noopener">${escapeHtml(href)}</a>` : '';
      return `<tr><td>${t(`category.${item.category}` as MessageKey)}</td><td>@${escapeHtml(item.targetUsername)}</td><td>${t(
        `status.${item.status}` as MessageKey,
      )}</td><td>${escapeHtml(isoDate(item.timestamp).slice(0, 16).replace('T', ' '))}</td><td>${link}</td><td>${escapeHtml(
        item.previewText,
      )}</td><td>${escapeHtml(item.errorReason)}</td></tr>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="${escapeHtml(locale)}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${t('report.title')}</title>
<style>
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;color:#0f172a;margin:32px;font-size:12px}
h1{font-size:20px;margin:0 0 4px}h2{font-size:14px;margin:24px 0 8px}
.muted{color:#64748b}.cards{display:flex;gap:12px}.card{border:1px solid #e2e8f0;border-radius:8px;padding:8px 12px;min-width:110px}
.card b{display:block;font-size:18px}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #e2e8f0;padding:4px 6px;text-align:left;vertical-align:top;word-break:break-word}
th{background:#f8fafc}a{color:#0f766e}footer{margin-top:24px;font-size:11px}
@media print{body{margin:12mm}a{color:inherit}}
</style>
</head>
<body>
<h1>${t('report.title')}</h1>
<p class="muted">${t('report.generated', { date })} · ${escapeHtml(data.jobId)}</p>
<p><b>${t('report.targets')}:</b> ${data.targetUsernames.map((u) => `@${escapeHtml(u)}`).join(', ')}</p>
<h2>${t('report.summary')}</h2>
<div class="cards">
<div class="card">${t('done.cleaned')}<b>${summary.cleaned}</b></div>
<div class="card">${t('done.unavailable')}<b>${summary.unavailable}</b></div>
<div class="card">${t('done.failed')}<b>${summary.failedOrSkipped}</b></div>
</div>
<h2>${t('report.items')} (${summary.total})</h2>
<table>
<thead><tr><th>${t('report.colCategory')}</th><th>${t('report.colTarget')}</th><th>${t('report.colStatus')}</th><th>${t(
    'report.colDate',
  )}</th><th>${t('report.colLink')}</th><th>${t('report.colPreview')}</th><th>${t('report.colReason')}</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
<footer class="muted">${t('report.disclaimer')}</footer>
</body>
</html>`;
}
