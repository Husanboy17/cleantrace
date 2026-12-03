import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TraceStore, deleteCleanTraceDb } from '@/storage/db';
import type { TraceItem } from '@/core/parser';

let store: TraceStore;
let dbName: string;
let clock = 0;

function item(id: string, seq: number, overrides: Partial<TraceItem> = {}): TraceItem {
  return {
    id,
    jobId: 'job-1',
    seq,
    category: 'comment',
    targetUsername: 'target.user',
    sourceUrl: null,
    threadTitle: null,
    threadId: null,
    timestamp: 1_700_000_000_000,
    previewText: id,
    matchedBy: 'media_owner',
    sourcePath: 'comments/post_comments_1.json',
    status: 'pending',
    errorReason: null,
    ...overrides,
  };
}

beforeEach(async () => {
  dbName = `cleantrace-test-${crypto.randomUUID()}`;
  clock = 1000;
  store = await TraceStore.open({ name: dbName, now: () => ++clock });
});

afterEach(async () => {
  store.close();
  await deleteCleanTraceDb(dbName);
});

describe('TraceStore', () => {
  it('creates jobs and lists newest first', async () => {
    await store.createJob('job-1', ['target.user']);
    await store.createJob('job-2', ['other']);
    expect((await store.listJobs()).map((j) => j.id)).toEqual(['job-2', 'job-1']);
    await expect(store.createJob('job-1', [])).rejects.toThrow();
  });

  it('inserts a batch atomically and updates job stats', async () => {
    await store.createJob('job-1', ['target.user']);
    const inserted = await store.insertTraceItems('job-1', [item('a', 0), item('b', 1, { category: 'like' }), item('c', 2)]);
    expect(inserted).toBe(3);

    const job = await store.getJob('job-1');
    expect(job?.state).toBe('ready');
    expect(job?.stats.total).toBe(3);
    expect(job?.stats.byCategory).toEqual({ comment: 2, like: 1, dm_share: 0, saved: 0, repost: 0 });

    expect(await store.insertTraceItems('job-1', [item('a', 0), item('d', 3)])).toBe(1);
    expect((await store.getItemsByJob('job-1')).length).toBe(4);
  });

  it('rolls back the whole batch when one item is invalid', async () => {
    await store.createJob('job-1', ['target.user']);
    await expect(store.insertTraceItems('job-1', [item('a', 0), item('x', 1, { jobId: 'other-job' })])).rejects.toThrow(/another job/);
    expect(await store.getItemsByJob('job-1')).toEqual([]);
    await expect(store.insertTraceItems('missing', [item('a', 0, { jobId: 'missing' })])).rejects.toThrow(/Job not found/);
  });

  it('serves pending items in import order and resumes after status updates', async () => {
    await store.createJob('job-1', ['target.user']);
    await store.insertTraceItems('job-1', [item('zz', 0), item('aa', 1), item('mm', 2), item('bb', 3)]);

    const first = await store.getNextPendingBatch('job-1', 2);
    expect(first.map((i) => i.id)).toEqual(['zz', 'aa']);

    await store.updateTraceItemStatus('zz', 'cleaned');
    await store.updateTraceItemStatus('aa', 'failed', 'Button not found');
    expect((await store.getNextPendingBatch('job-1', 2)).map((i) => i.id)).toEqual(['mm', 'bb']);

    expect(await store.getTraceItem('aa')).toMatchObject({ status: 'failed', errorReason: 'Button not found' });
    expect(await store.countByStatus('job-1')).toEqual({ pending: 2, processing: 0, cleaned: 1, skipped: 0, failed: 1 });
    expect((await store.getJob('job-1'))?.stats.byStatus).toEqual({ pending: 2, processing: 0, cleaned: 1, skipped: 0, failed: 1 });
  });

  it('requeues items stuck in processing after a restart', async () => {
    await store.createJob('job-1', ['target.user']);
    await store.insertTraceItems('job-1', [item('a', 0), item('b', 1)]);
    await store.updateTraceItemStatus('a', 'processing');

    store.close();
    store = await TraceStore.open({ name: dbName, now: () => ++clock });

    expect((await store.getNextPendingBatch('job-1', 10)).map((i) => i.id)).toEqual(['b']);
    expect(await store.requeueProcessing('job-1')).toBe(1);
    expect((await store.getNextPendingBatch('job-1', 10)).map((i) => i.id)).toEqual(['a', 'b']);
  });

  it('keeps jobs isolated', async () => {
    await store.createJob('job-1', ['t']);
    await store.createJob('job-2', ['t']);
    await store.insertTraceItems('job-1', [item('a', 0)]);
    await store.insertTraceItems('job-2', [item('b', 0, { jobId: 'job-2' })]);
    expect((await store.getNextPendingBatch('job-2', 10)).map((i) => i.id)).toEqual(['b']);
  });

  it('records an append-only audit trail', async () => {
    await store.createJob('job-1', ['target.user']);
    await store.insertTraceItems('job-1', [item('a', 0)]);
    await store.updateTraceItemStatus('a', 'cleaned');
    await store.setJobState('job-1', 'completed');
    await store.appendAuditLog({ jobId: 'job-1', action: 'note', itemId: null, fromStatus: null, toStatus: null, message: 'done' });

    const logs = await store.getAuditLogs('job-1');
    expect(logs.map((l) => l.action)).toEqual(['job_created', 'items_imported', 'status_changed', 'job_state_changed', 'note']);
    expect(logs[2]).toMatchObject({ itemId: 'a', fromStatus: 'pending', toStatus: 'cleaned' });
    expect(logs.every((l, i) => i === 0 || l.timestamp > (logs[i - 1]?.timestamp ?? 0))).toBe(true);
  });

  it('deletes one job with its items and logs', async () => {
    await store.createJob('job-1', ['t']);
    await store.createJob('job-2', ['t']);
    await store.insertTraceItems('job-1', [item('a', 0)]);
    await store.insertTraceItems('job-2', [item('b', 0, { jobId: 'job-2' })]);
    await store.deleteJob('job-1');
    expect(await store.getJob('job-1')).toBeUndefined();
    expect(await store.getItemsByJob('job-1')).toEqual([]);
    expect(await store.getAuditLogs('job-1')).toEqual([]);
    expect(await store.getItemsByJob('job-2')).toHaveLength(1);
  });

  it('purges all data', async () => {
    await store.createJob('job-1', ['target.user']);
    await store.insertTraceItems('job-1', [item('a', 0)]);
    await store.purgeAllData();
    expect(await store.listJobs()).toEqual([]);
    expect(await store.getItemsByJob('job-1')).toEqual([]);
    expect(await store.getAuditLogs('job-1')).toEqual([]);
  });

  it('throws on unknown items', async () => {
    await expect(store.updateTraceItemStatus('nope', 'cleaned')).rejects.toThrow(/not found/);
  });
});
