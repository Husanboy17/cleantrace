export function downloadText(filename: string, content: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Opens the report in a new tab where the user prints it to PDF; the page itself carries no scripts. */
export async function openPrintView(html: string): Promise<void> {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  await chrome.tabs.create({ url });
  setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
}
