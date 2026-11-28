export class RequestTasks {
  track<T>(operation: Promise<T>): Promise<T> {
    const pending = operation.finally(() => this._pending.delete(pending));
    this._pending.add(pending);
    return pending;
  }

  async settle(): Promise<void> {
    while (this._pending.size) {
      await Promise.allSettled([...this._pending]);
    }
  }

  private readonly _pending = new Set<Promise<unknown>>();
}
