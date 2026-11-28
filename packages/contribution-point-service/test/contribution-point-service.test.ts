import { ContributionPointService } from '../src/index.ts';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

describe('individual contributions connected to their owning point', () => {
  it('connects pending contributions to independent points', () => {
    /// @case One source registers individual contributions before their receiving points exist.
    /// @expect Each handler receives only its own validated contribution and source context.
    const report = vi.fn();
    const service = new ContributionPointService<{ directory: string }>(report);
    const source = { directory: '/provider' };
    service.registerContribution('routes', { sourceId: 'one', source, value: { count: '2' } });
    service.registerContribution('actions', { sourceId: 'one', source, value: ['save'] });
    const routes = { added: vi.fn(), removed: vi.fn() };
    const actions = { added: vi.fn(), removed: vi.fn() };
    service.registerPoint({
      id: 'routes',
      schema: z.object({ count: z.coerce.number() }),
      handler: routes,
    });
    service.registerPoint({ id: 'actions', schema: z.array(z.string()), handler: actions });
    expect(routes.added).toHaveBeenCalledExactlyOnceWith({
      sourceId: 'one',
      source,
      value: { count: 2 },
    });
    expect(actions.added).toHaveBeenCalledExactlyOnceWith({
      sourceId: 'one',
      source,
      value: ['save'],
    });
    expect(routes.removed).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  it('rejects duplicate registration rather than comparing or replacing data', () => {
    /// @case A caller repeats a contribution, then explicitly withdraws and registers it again.
    /// @expect Repeating is a registration error; explicit withdrawal and re-registration notify.
    const service = new ContributionPointService<undefined>(vi.fn());
    const handler = { added: vi.fn(), removed: vi.fn() };
    service.registerPoint({ id: 'actions', schema: z.string(), handler });
    const entry = { sourceId: 'one', source: undefined, value: 'save' };
    service.registerContribution('actions', entry);
    expect(() => service.registerContribution('actions', entry)).toThrow(/already registered/);
    expect(() => service.registerContribution('actions', { ...entry, value: 'open' }))
      .toThrow(/already registered/);
    expect(handler.added).toHaveBeenCalledTimes(1);
    service.unregisterContribution('actions', 'one');
    expect(handler.removed).toHaveBeenCalledExactlyOnceWith(entry);
    service.registerContribution('actions', entry);
    expect(handler.added).toHaveBeenCalledTimes(2);
  });

  it('keeps a point owned by its original handler when another owner registers the same ID', () => {
    /// @case Another owner tries to register an existing point ID.
    /// @expect The error is visible and subsequent contributions still reach the original owner.
    const service = new ContributionPointService<undefined>(vi.fn());
    const original = { added: vi.fn(), removed: vi.fn() };
    const duplicate = { added: vi.fn(), removed: vi.fn() };
    service.registerPoint({ id: 'actions', schema: z.string(), handler: original });
    expect(() => service.registerPoint({ id: 'actions', schema: z.number(), handler: duplicate }))
      .toThrow(/already registered/);
    service.registerContribution('actions', { sourceId: 'one', source: undefined, value: 'save' });
    expect(original.added).toHaveBeenCalledTimes(1);
    expect(duplicate.added).not.toHaveBeenCalled();
  });

  it('validates only the contribution being connected and reports invalid input', () => {
    /// @case A valid entry is followed by invalid and valid entries, then individual withdrawals.
    /// @expect Unrelated entries are not reparsed; invalid values never reach either callback.
    const report = vi.fn();
    const parsed: string[] = [];
    const service = new ContributionPointService<undefined>(report);
    const handler = { added: vi.fn(), removed: vi.fn() };
    service.registerPoint({
      id: 'actions',
      schema: z.string().transform((value) => {
        parsed.push(value);
        return value.toUpperCase();
      }),
      handler,
    });
    service.registerContribution('actions', { sourceId: 'one', source: undefined, value: 'save' });
    service.registerContribution('actions', { sourceId: 'invalid', source: undefined, value: 42 });
    service.registerContribution('actions', { sourceId: 'two', source: undefined, value: 'open' });
    service.unregisterContribution('actions', 'invalid');
    service.unregisterContribution('actions', 'two');
    expect(parsed).toEqual(['save', 'open']);
    expect(handler.added.mock.calls.map(([entry]) => entry.value)).toEqual(['SAVE', 'OPEN']);
    expect(handler.removed.mock.calls.map(([entry]) => entry.value)).toEqual(['OPEN']);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0][0].message).toContain('\'actions\' from \'invalid\'');
    expect(report.mock.calls[0][0].cause).toBeInstanceOf(z.ZodError);
  });

  it('withdraws one contribution without affecting other points or sources', () => {
    /// @case Two sources share a point; one also contributes to another point.
    /// @expect Withdrawal targets only the explicitly named point and source.
    const service = new ContributionPointService<undefined>(vi.fn());
    const first = { added: vi.fn(), removed: vi.fn() };
    const second = { added: vi.fn(), removed: vi.fn() };
    service.registerPoint({ id: 'first', schema: z.string(), handler: first });
    service.registerPoint({ id: 'second', schema: z.string(), handler: second });
    service.registerContribution('first', { sourceId: 'one', source: undefined, value: 'a' });
    service.registerContribution('first', { sourceId: 'two', source: undefined, value: 'b' });
    service.registerContribution('second', { sourceId: 'one', source: undefined, value: 'c' });
    service.unregisterContribution('first', 'one');
    service.unregisterContribution('first', 'one');
    expect(first.removed).toHaveBeenCalledExactlyOnceWith({
      sourceId: 'one',
      source: undefined,
      value: 'a',
    });
    expect(second.removed).not.toHaveBeenCalled();
    service.unregisterContribution('first', 'two');
    expect(first.removed.mock.lastCall?.[0].value).toBe('b');
  });

  it('withdraws pending data and validates remaining entries when the point arrives', () => {
    /// @case A pending source leaves; valid and invalid registrations remain for a late receiver.
    /// @expect The withdrawn value is never delivered or validated; invalid data is reported.
    const report = vi.fn();
    const service = new ContributionPointService<undefined>(report);
    service.registerContribution('actions', { sourceId: 'gone', source: undefined, value: 1 });
    service.registerContribution('actions', {
      sourceId: 'valid',
      source: undefined,
      value: 'save',
    });
    service.registerContribution('actions', { sourceId: 'invalid', source: undefined, value: 2 });
    service.unregisterContribution('actions', 'gone');
    const handler = { added: vi.fn(), removed: vi.fn() };
    service.registerPoint({ id: 'actions', schema: z.string(), handler });
    expect(handler.added).toHaveBeenCalledExactlyOnceWith({
      sourceId: 'valid',
      source: undefined,
      value: 'save',
    });
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0][0].message).toContain('invalid');
  });

  it('honors withdrawal and new publication during pending delivery', () => {
    /// @case The first callback withdraws a pending entry and registers another contribution.
    /// @expect Each remaining entry connects once; withdrawal targets only connected entries.
    const service = new ContributionPointService<undefined>(vi.fn());
    const first = { sourceId: 'one', source: undefined, value: 'save' };
    const second = { sourceId: 'two', source: undefined, value: 'open' };
    const third = { sourceId: 'three', source: undefined, value: 'close' };
    service.registerContribution('actions', first);
    service.registerContribution('actions', second);
    const received: string[] = [];
    const removed = vi.fn();
    service.registerPoint({
      id: 'actions',
      schema: z.string(),
      handler: {
        added(entry) {
          received.push(entry.value);
          if (entry.sourceId === 'one') {
            service.unregisterContribution('actions', 'two');
            service.registerContribution('actions', third);
          }
        },
        removed,
      },
    });
    expect(received).toEqual(['save', 'close']);
    expect(removed).not.toHaveBeenCalled();
    service.unregisterContribution('actions', 'one');
    service.unregisterContribution('actions', 'three');
    expect(removed.mock.calls.map(([entry]) => entry.value)).toEqual(['save', 'close']);
  });

  it('releases a point and revalidates retained registrations for its next owner', () => {
    /// @case A receiver unloads while sources remain, one source leaves, and a new owner arrives.
    /// @expect Cleanup reaches accepted entries once; the new schema validates only live sources.
    const service = new ContributionPointService<undefined>(vi.fn());
    const old = { added: vi.fn(), removed: vi.fn() };
    service.registerPoint({ id: 'actions', schema: z.string(), handler: old });
    service.registerContribution('actions', { sourceId: 'one', source: undefined, value: 'save' });
    service.registerContribution('actions', { sourceId: 'two', source: undefined, value: 'open' });
    service.unregisterPoint('actions');
    service.unregisterPoint('actions');
    expect(old.removed.mock.calls.map(([entry]) => entry.value)).toEqual(['save', 'open']);
    service.unregisterContribution('actions', 'two');
    const next = { added: vi.fn(), removed: vi.fn() };
    service.registerPoint({
      id: 'actions',
      schema: z.string().transform((value) => value.toUpperCase()),
      handler: next,
    });
    expect(next.added.mock.calls.map(([entry]) => entry.value)).toEqual(['SAVE']);
    service.unregisterContribution('actions', 'one');
    expect(next.removed.mock.calls.map(([entry]) => entry.value)).toEqual(['SAVE']);
  });

  it('finishes owner cleanup and pending delivery when one callback throws', () => {
    /// @case One pending addition throws, and one removal throws when its owner leaves.
    /// @expect Other entries still connect and disconnect; a fresh owner can claim the point.
    const report = vi.fn();
    const service = new ContributionPointService<undefined>(report);
    for (const sourceId of ['one', 'two']) {
      service.registerContribution('actions', { sourceId, source: undefined, value: sourceId });
    }
    const removed = vi.fn();
    const added = vi.fn(({ sourceId }: { sourceId: string }) => {
      if (sourceId === 'one') {
        throw new Error('addition failed');
      }
    });
    service.registerPoint({ id: 'actions',
      schema: z.string(),
      handler: {
        added,
        removed(entry) {
          removed(entry);
          if (entry.sourceId === 'one') {
            throw new Error('removal failed');
          }
        },
      } });
    expect(added).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenCalledTimes(1);
    expect(() => service.unregisterPoint('actions')).toThrow(AggregateError);
    expect(removed).toHaveBeenCalledTimes(2);
    const next = { added: vi.fn(), removed: vi.fn() };
    service.registerPoint({ id: 'actions', schema: z.string(), handler: next });
    expect(next.added).toHaveBeenCalledTimes(2);
  });

  it('lets the caller handle receiver failures and explicitly withdraw the registration', () => {
    /// @case A receiver throws after the registry accepts a contribution.
    /// @expect The failure reaches the caller, which can explicitly withdraw that entry.
    const report = vi.fn();
    const service = new ContributionPointService<undefined>(report);
    const failure = new Error('receiver failed');
    const removed = vi.fn();
    service.registerPoint({
      id: 'actions',
      schema: z.string(),
      handler: {
        added() {
          throw failure;
        },
        removed,
      },
    });
    const entry = { sourceId: 'one', source: undefined, value: 'save' };
    expect(() => service.registerContribution('actions', entry)).toThrow(failure);
    service.unregisterContribution('actions', 'one');
    expect(removed).toHaveBeenCalledExactlyOnceWith(entry);
    expect(report).not.toHaveBeenCalled();
  });
});
