/**
 * Runs many reads at once, politely: at most `perKey` at a time against one
 * job system (or one feed), fewer for the keys `caps` names, and at most
 * `total` in all. Waiting work starts in order of priority, highest first,
 * then in the order it was asked for. A stopped signal takes waiting work off
 * the queue.
 */
export class Limiter {
  private readonly perKey: number;
  private readonly caps: ReadonlyMap<string, number>;
  private readonly total: number;
  private active = 0;
  private readonly activeBy = new Map<string, number>();
  private readonly waiting: { key: string; priority: number; seq: number; go: () => void }[] = [];
  private seq = 0;

  constructor(perKey: number, total: number, caps: Readonly<Record<string, number>> = {}) {
    this.perKey = Math.max(1, perKey);
    this.caps = new Map(Object.entries(caps).map(([key, cap]) => [key, Math.max(1, cap)]));
    this.total = Math.max(1, total);
  }

  /** How many are running now against one key, and in all. For tests and notes. */
  running(key?: string): number {
    return key === undefined ? this.active : (this.activeBy.get(key) ?? 0);
  }

  run<T>(key: string, priority: number, task: () => Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      const waiter = {
        key,
        priority,
        seq: this.seq++,
        go: (): void => {
          signal.removeEventListener("abort", onAbort);
          this.active++;
          this.activeBy.set(key, (this.activeBy.get(key) ?? 0) + 1);
          Promise.resolve()
            .then(task)
            .then(resolve, reject)
            .finally(() => {
              this.active--;
              this.activeBy.set(key, (this.activeBy.get(key) ?? 1) - 1);
              this.pump();
            });
        },
      };
      const onAbort = (): void => {
        const i = this.waiting.indexOf(waiter);
        if (i >= 0) {
          this.waiting.splice(i, 1);
          reject(signal.reason);
        }
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.waiting.push(waiter);
      this.pump();
    });
  }

  private pump(): void {
    while (this.active < this.total) {
      let best = -1;
      for (let i = 0; i < this.waiting.length; i++) {
        const w = this.waiting[i]!;
        if ((this.activeBy.get(w.key) ?? 0) >= (this.caps.get(w.key) ?? this.perKey)) continue;
        const b = best < 0 ? null : this.waiting[best]!;
        if (!b || w.priority > b.priority || (w.priority === b.priority && w.seq < b.seq)) best = i;
      }
      if (best < 0) return;
      const [next] = this.waiting.splice(best, 1);
      next!.go();
    }
  }
}
