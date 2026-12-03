import { openDB, deleteDB, type DBSchema, type IDBPDatabase, type IDBPTransaction } from 'idb';
import { emptyCounts, type CategoryCounts, type TraceAuditSummary, type TraceCategory, type TraceItem, type TraceStatus } from '@/core/parser/types';

export const DB_NAME = 'cleantrace';
export const DB_VERSION = 1;

export type JobState = 'draft' | 'ready' | 'running' | 'paused' | 'completed' | 'cancelled' | 'error';

export interface JobStats {
  total: number;
  byStatus: Record<TraceStatus, number>;
  byCategory: CategoryCounts;
}

export interface JobRecord {
  id: string;
  targetUsernames: string[];
  createdAt: number;
  updatedAt: number;
  state: JobState;
  stats: JobStats;
  summary: TraceAuditSummary | null;
}

export type AuditAction = 'job_created' | 'items_imported' | 'status_changed' | 'job_state_changed' | 'note';

export interface AuditLogEntry {
  id?: number;
  jobId: string;
  timestamp: number;
  action: AuditAction;
  itemId: string | null;
  fromStatus: TraceStatus | null;
  toStatus: TraceStatus | null;
  message: string | null;
}

interface CleanTraceSchema extends DBSchema {
  jobs: {
    key: string;
    value: JobRecord;
    indexes: { createdAt: number };
  };
  traceItems: {
    key: string;
    value: TraceItem;
    indexes: {
      jobId: string;
      status: TraceStatus;
      category: TraceCategory;
      jobId_status: [string, TraceStatus];
      jobId_status_seq: [string, TraceStatus, number];
    };
  };
  auditLogs: {
    key: number;
    value: AuditLogEntry;
    indexes: { jobId: string; timestamp: number };
  };
}

export type CleanTraceDb = IDBPDatabase<CleanTraceSchema>;

const ALL_STORES = ['jobs', 'traceItems', 'auditLogs'] as const;
type WriteTx = IDBPTransaction<CleanTraceSchema, ['jobs', 'traceItems', 'auditLogs'], 'readwrite'>;

export interface StorageOptions {
  name?: string;
  now?: () => number;
}

export function emptyJobStats(): JobStats {
  return {
    total: 0,
    byStatus: { pending: 0, processing: 0, cleaned: 0, skipped: 0, failed: 0 },
    byCategory: emptyCounts(),
  };
}

export function openCleanTraceDb(name: string = DB_NAME): Promise<CleanTraceDb> {
  return openDB<CleanTraceSchema>(name, DB_VERSION, {
    upgrade(db) {
      const jobs = db.createObjectStore('jobs', { keyPath: 'id' });
      jobs.createIndex('createdAt', 'createdAt');

      const items = db.createObjectStore('traceItems', { keyPath: 'id' });
      items.createIndex('jobId', 'jobId');
      items.createIndex('status', 'status');
      items.createIndex('category', 'category');
      items.createIndex('jobId_status', ['jobId', 'status']);
      items.createIndex('jobId_status_seq', ['jobId', 'status', 'seq']);

      const logs = db.createObjectStore('auditLogs', { keyPath: 'id', autoIncrement: true });
      logs.createIndex('jobId', 'jobId');
      logs.createIndex('timestamp', 'timestamp');
    },
  });
}

export class TraceStore {
  private constructor(
    private readonly db: CleanTraceDb,
    private readonly now: () => number,
  ) {}

  static async open(options: StorageOptions = {}): Promise<TraceStore> {
    return new TraceStore(await openCleanTraceDb(options.name), options.now ?? Date.now);
  }

  close(): void {
    this.db.close();
  }

  async createJob(id: string, targetUsernames: string[]): Promise<JobRecord> {
    const at = this.now();
    const job: JobRecord = { id, targetUsernames, createdAt: at, updatedAt: at, state: 'draft', stats: emptyJobStats(), summary: null };
    await this.write(async (tx) => {
      await tx.objectStore('jobs').add(job);
      await tx.objectStore('auditLogs').add(this.log(id, 'job_created', { message: targetUsernames.join(',') }));
    });
    return job;
  }

  getJob(id: string): Promise<JobRecord | undefined> {
    return this.db.get('jobs', id);
  }

  async listJobs(): Promise<JobRecord[]> {
    return (await this.db.getAllFromIndex('jobs', 'createdAt')).reverse();
  }

  async setJobState(id: string, state: JobState): Promise<JobRecord> {
    return this.write(async (tx) => {
      const job = await tx.objectStore('jobs').get(id);
      if (!job) throw new Error(`Job not found: ${id}`);
      const updated = { ...job, state, updatedAt: this.now() };
      await tx.objectStore('jobs').put(updated);
      await tx.objectStore('auditLogs').add(this.log(id, 'job_state_changed', { message: `${job.state}->${state}` }));
      return updated;
    });
  }

  /** Inserts the whole batch in one transaction: either every item lands or none do. */
  async insertTraceItems(jobId: string, items: readonly TraceItem[], summary: TraceAuditSummary | null = null): Promise<number> {
    return this.write(async (tx) => {
      const job = await tx.objectStore('jobs').get(jobId);
      if (!job) throw new Error(`Job not found: ${jobId}`);
      const itemStore = tx.objectStore('traceItems');
      let inserted = 0;
      for (const item of items) {
        if (item.jobId !== jobId) throw new Error(`Item ${item.id} belongs to another job`);
        if ((await itemStore.getKey(item.id)) !== undefined) continue;
        await itemStore.add(item);
        inserted++;
      }
      const stats = await this.computeStats(itemStore.index('jobId'), jobId);
      await tx.objectStore('jobs').put({ ...job, stats, summary: summary ?? job.summary, state: 'ready', updatedAt: this.now() });
      await tx.objectStore('auditLogs').add(this.log(jobId, 'items_imported', { message: String(inserted) }));
      return inserted;
    });
  }

  getTraceItem(id: string): Promise<TraceItem | undefined> {
    return this.db.get('traceItems', id);
  }

  getItemsByJob(jobId: string): Promise<TraceItem[]> {
    return this.db.getAllFromIndex('traceItems', 'jobId', jobId);
  }

  async updateTraceItemStatus(id: string, status: TraceStatus, errorReason: string | null = null): Promise<TraceItem> {
    return this.write(async (tx) => {
      const itemStore = tx.objectStore('traceItems');
      const item = await itemStore.get(id);
      if (!item) throw new Error(`Trace item not found: ${id}`);
      const updated: TraceItem = { ...item, status, errorReason: status === 'failed' || status === 'skipped' ? errorReason : null };
      await itemStore.put(updated);

      const job = await tx.objectStore('jobs').get(item.jobId);
      if (job && item.status !== status) {
        const byStatus = { ...job.stats.byStatus };
        byStatus[item.status] = Math.max(0, byStatus[item.status] - 1);
        byStatus[status]++;
        await tx.objectStore('jobs').put({ ...job, stats: { ...job.stats, byStatus }, updatedAt: this.now() });
      }
      await tx.objectStore('auditLogs').add(
        this.log(item.jobId, 'status_changed', { itemId: id, fromStatus: item.status, toStatus: status, message: errorReason }),
      );
      return updated;
    });
  }

  /** Pending items in import order; status changes move processed items out of the range, so repeated calls resume. */
  getNextPendingBatch(jobId: string, limit: number): Promise<TraceItem[]> {
    const range = IDBKeyRange.bound([jobId, 'pending', -Infinity], [jobId, 'pending', Infinity]);
    return this.db.getAllFromIndex('traceItems', 'jobId_status_seq', range, limit);
  }

  /** After a crash or restart, items left in `processing` are returned to `pending` so they are retried exactly once. */
  async requeueProcessing(jobId: string): Promise<number> {
    const stuck = await this.db.getAllFromIndex('traceItems', 'jobId_status', [jobId, 'processing']);
    for (const item of stuck) await this.updateTraceItemStatus(item.id, 'pending');
    return stuck.length;
  }

  /** Puts failed items back in the queue for a retry run. */
  async requeueFailed(jobId: string): Promise<number> {
    const failed = await this.db.getAllFromIndex('traceItems', 'jobId_status', [jobId, 'failed']);
    for (const item of failed) await this.updateTraceItemStatus(item.id, 'pending');
    return failed.length;
  }

  async countByStatus(jobId: string): Promise<Record<TraceStatus, number>> {
    const counts = emptyJobStats().byStatus;
    for (const status of Object.keys(counts) as TraceStatus[]) {
      counts[status] = await this.db.countFromIndex('traceItems', 'jobId_status', [jobId, status]);
    }
    return counts;
  }

  async appendAuditLog(entry: Omit<AuditLogEntry, 'id' | 'timestamp'>): Promise<number> {
    return this.db.add('auditLogs', { ...entry, timestamp: this.now() });
  }

  getAuditLogs(jobId: string): Promise<AuditLogEntry[]> {
    return this.db.getAllFromIndex('auditLogs', 'jobId', jobId);
  }

  async deleteJob(jobId: string): Promise<void> {
    await this.write(async (tx) => {
      for (const key of await tx.objectStore('traceItems').index('jobId').getAllKeys(jobId)) await tx.objectStore('traceItems').delete(key);
      for (const key of await tx.objectStore('auditLogs').index('jobId').getAllKeys(jobId)) await tx.objectStore('auditLogs').delete(key);
      await tx.objectStore('jobs').delete(jobId);
    });
  }

  /** Privacy wipe: clears every store in one transaction. */
  async purgeAllData(): Promise<void> {
    await this.write((tx) =>
      Promise.all([tx.objectStore('jobs').clear(), tx.objectStore('traceItems').clear(), tx.objectStore('auditLogs').clear()]),
    );
  }

  /** Runs `body` in one readwrite transaction; any thrown error aborts it so no partial writes persist. */
  private async write<T>(body: (tx: WriteTx) => Promise<T>): Promise<T> {
    const tx = this.db.transaction([...ALL_STORES], 'readwrite') as WriteTx;
    try {
      const result = await body(tx);
      await tx.done;
      return result;
    } catch (error) {
      try {
        tx.abort();
      } catch {
        // Already finished or aborted by the failing request.
      }
      await tx.done.catch(() => undefined);
      throw error;
    }
  }

  private async computeStats(
    index: { getAll: (query: string) => Promise<TraceItem[]> },
    jobId: string,
  ): Promise<JobStats> {
    const stats = emptyJobStats();
    for (const item of await index.getAll(jobId)) {
      stats.total++;
      stats.byStatus[item.status]++;
      stats.byCategory[item.category]++;
    }
    return stats;
  }

  private log(
    jobId: string,
    action: AuditAction,
    fields: Partial<Pick<AuditLogEntry, 'itemId' | 'fromStatus' | 'toStatus' | 'message'>> = {},
  ): AuditLogEntry {
    return {
      jobId,
      timestamp: this.now(),
      action,
      itemId: fields.itemId ?? null,
      fromStatus: fields.fromStatus ?? null,
      toStatus: fields.toStatus ?? null,
      message: fields.message ?? null,
    };
  }
}

/** Removes the whole database, e.g. when the user wipes all local data and closes every connection first. */
export function deleteCleanTraceDb(name: string = DB_NAME): Promise<void> {
  return deleteDB(name);
}
