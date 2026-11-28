import type { z } from 'zod';

export interface Contribution<TValue, TSource> {
  readonly sourceId: string;
  readonly source: TSource;
  readonly value: TValue;
}

export interface ContributionPointDefinition<TValue, TSource> {
  readonly id: string;
  readonly schema: z.ZodType<TValue>;
  /**
   * One receiving subsystem. Callbacks run after the registry mutation, synchronously.
   * Direct delivery failures propagate; pending replay reports failures and continues.
   * The receiver owns asynchronous effects.
   */
  readonly handler: {
    added(contribution: Contribution<TValue, TSource>): void;
    removed(contribution: Contribution<TValue, TSource>): void;
  };
}

interface Point<TSource> {
  readonly schema: z.ZodType;
  readonly added: (contribution: Contribution<unknown, TSource>) => void;
  readonly removed: (contribution: Contribution<unknown, TSource>) => void;
  readonly accepted: Map<string, Contribution<unknown, TSource>>;
}

/**
 * Local registry and connector for named contribution contracts.
 * Registration is explicit, keyed by point and source. There is no replacement or content diffing.
 * Contributions wait for an absent receiver and are validated when connected. Invalid entries
 * are reported and remain unaccepted until the caller withdraws them. Inputs are not cloned or
 * observed for mutation; changes require explicit withdrawal and a new registration.
 */
export class ContributionPointService<TSource> {
  constructor(reportError: (error: Error) => void) {
    this._reportError = reportError;
  }

  registerPoint<TValue>({
    id,
    schema,
    handler,
  }: ContributionPointDefinition<TValue, TSource>): void {
    if (this._points.has(id)) {
      throw new Error(`Contribution point '${id}' is already registered.`);
    }
    const point: Point<TSource> = {
      schema,
      added: (entry) => handler.added(entry as Contribution<TValue, TSource>),
      removed: (entry) => handler.removed(entry as Contribution<TValue, TSource>),
      accepted: new Map(),
    };
    this._points.set(id, point);
    for (const [sourceId, entry] of [...this._contributions.get(id) ?? []]) {
      if (this._points.get(id) !== point) {
        break;
      }
      // A preceding callback can withdraw or connect another pending contribution.
      if (this._contributions.get(id)?.get(sourceId) === entry && !point.accepted.has(sourceId)) {
        try {
          this._connect(id, point, entry);
        } catch (cause) {
          this._reportError(new Error(
            `Could not connect pending contribution to '${id}' from '${sourceId}'.`, { cause },
          ));
        }
      }
    }
  }

  unregisterPoint(id: string): void {
    const point = this._points.get(id);
    if (!point) {
      return;
    }
    this._points.delete(id);
    const accepted = [...point.accepted.values()];
    point.accepted.clear();
    const errors: unknown[] = [];
    for (const entry of accepted) {
      try {
        point.removed(entry);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) {
      throw new AggregateError(errors, `Contribution point '${id}' cleanup failed.`);
    }
  }

  registerContribution(pointId: string, contribution: Contribution<unknown, TSource>): void {
    let entries = this._contributions.get(pointId);
    if (!entries) {
      entries = new Map();
      this._contributions.set(pointId, entries);
    }
    if (entries.has(contribution.sourceId)) {
      throw new Error(
        `Contribution to '${pointId}' from '${contribution.sourceId}' is already registered.`,
      );
    }
    entries.set(contribution.sourceId, contribution);
    const point = this._points.get(pointId);
    if (point) {
      this._connect(pointId, point, contribution);
    }
  }

  unregisterContribution(pointId: string, sourceId: string): void {
    const entries = this._contributions.get(pointId);
    if (!entries?.delete(sourceId)) {
      return;
    }
    if (entries.size === 0) {
      this._contributions.delete(pointId);
    }
    const point = this._points.get(pointId);
    const accepted = point?.accepted.get(sourceId);
    if (point && accepted) {
      point.accepted.delete(sourceId);
      point.removed(accepted);
    }
  }

  private readonly _reportError: (error: Error) => void;
  private readonly _points = new Map<string, Point<TSource>>();
  private readonly _contributions = new Map<
    string, Map<string, Contribution<unknown, TSource>>
  >();

  private _connect(id: string, point: Point<TSource>, entry: Contribution<unknown, TSource>): void {
    const result = point.schema.safeParse(entry.value);
    if (!result.success) {
      this._reportError(new Error(
        `Invalid contribution to '${id}' from '${entry.sourceId}'.`,
        { cause: result.error },
      ));
      return;
    }
    const accepted = { sourceId: entry.sourceId, source: entry.source, value: result.data };
    point.accepted.set(entry.sourceId, accepted);
    point.added(accepted);
  }
}
