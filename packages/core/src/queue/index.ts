import {
  type JobRecord,
  type JobTotals,
  type OperationKind,
  type StageRecord,
  type TaskRecord,
  OPERATION_STAGES,
  emptyTotals,
  isActiveJobState,
  isTerminalTaskState,
} from '@ss98/shared-types';
import type { Collection } from '@ss98/storage';

export function newStages(op: OperationKind): StageRecord[] {
  return OPERATION_STAGES[op].map((kind) => ({
    kind,
    state: 'pending',
    startedAt: null,
    completedAt: null,
    attempts: 0,
    error: null,
    detail: null,
  }));
}

export function taskIdOf(jobId: string, itemId: string): string {
  return `${jobId}:${itemId}`;
}

export function computeTotals(tasks: Iterable<TaskRecord>): JobTotals {
  const t = emptyTotals();
  for (const task of tasks) {
    t.total++;
    switch (task.state) {
      case 'pending':
        t.pending++;
        break;
      case 'paused':
        t.pending++;
        break;
      case 'in_progress':
        t.inProgress++;
        break;
      case 'completed':
        t.completed++;
        break;
      case 'failed':
        t.failed++;
        break;
      case 'skipped':
        t.skipped++;
        break;
      case 'canceled':
        t.canceled++;
        break;
      case 'requires_attention':
        t.attention++;
        break;
    }
    if (task.partial) t.partial++;
  }
  return t;
}

/** True when an overwrite completed and verified but deletion did not complete. */
export function isPartial(task: TaskRecord): boolean {
  if (task.operation !== 'scramble_delete') return false;
  const by = (k: string) => task.stages.find((s) => s.kind === k);
  const editDone = by('edit')?.state === 'completed' && by('verify_edit')?.state === 'completed';
  const deleteDone = by('delete')?.state === 'completed' && by('verify_delete')?.state === 'completed';
  return editDone && !deleteDone && (task.state === 'failed' || task.state === 'canceled' || task.state === 'requires_attention');
}

/** Persistence for jobs and tasks. Storage-agnostic. */
export class QueueStore {
  constructor(
    readonly jobs: Collection<JobRecord>,
    readonly tasks: Collection<TaskRecord>,
  ) {}

  getJob(id: string): Promise<JobRecord | undefined> {
    return this.jobs.get(id);
  }

  putJob(job: JobRecord): Promise<void> {
    return this.jobs.put(job);
  }

  async listJobs(): Promise<JobRecord[]> {
    const all = await this.jobs.all();
    return all.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  }

  async tasksFor(jobId: string): Promise<TaskRecord[]> {
    const t = await this.tasks.where('jobId', jobId);
    return t.sort((a, b) => a.order - b.order);
  }

  putTask(task: TaskRecord): Promise<void> {
    return this.tasks.put(task);
  }

  putTasks(tasks: readonly TaskRecord[]): Promise<void> {
    return this.tasks.putMany(tasks);
  }

  /** Item ids that already have unfinished work in an active job (duplicate prevention). */
  async itemsWithActiveTasks(): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const jobs = (await this.jobs.all()).filter((j) => isActiveJobState(j.state));
    for (const j of jobs) {
      for (const t of await this.tasks.where('jobId', j.id)) {
        if (!isTerminalTaskState(t.state)) out.set(t.itemId, j.id);
      }
    }
    return out;
  }

  /** Latest task per item across all jobs (for status display). */
  async latestTaskByItem(): Promise<Map<string, TaskRecord>> {
    const out = new Map<string, TaskRecord>();
    for (const t of await this.tasks.all()) {
      const prev = out.get(t.itemId);
      if (!prev || prev.updatedAt < t.updatedAt) out.set(t.itemId, t);
    }
    return out;
  }

  async deleteJob(id: string): Promise<void> {
    await this.tasks.deleteWhere('jobId', id);
    await this.jobs.delete(id);
  }
}
