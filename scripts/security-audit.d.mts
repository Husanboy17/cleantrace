export interface AuditFinding {
  rule: string;
  detail: string;
  at: string;
}
export function stripComments(source: string): string;
export function auditSourceFile(path: string, source: string): AuditFinding[];
export function auditManifest(manifest: unknown): AuditFinding[];
export function runAudit(root?: string): { filesScanned: number; findings: AuditFinding[] };
