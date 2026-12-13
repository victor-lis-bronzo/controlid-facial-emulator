import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { evaluateAccess, spanActive, timeZoneActive, type RuleGraph, type TimeSpan } from './rules.js';
import { antipassbackBlocks, maskDenies, secondPersonGroups } from './special-cases.js';

/** 2024-01-01 is a Monday. */
const MONDAY = Date.UTC(2024, 0, 1) / 1000;
const allWeek = [true, true, true, true, true, true, true];
const span = (over: Partial<TimeSpan> = {}): TimeSpan => ({
  start: 0,
  end: 86_399,
  weekdays: allWeek,
  holidays: [false, false, false],
  ...over,
});

const id = fc.integer({ min: 1, max: 4 });
const link = <K extends string>(a: K): fc.Arbitrary<Record<K | 'ruleId', number>[]> =>
  fc.array(fc.record({ [a]: id, ruleId: id }) as fc.Arbitrary<Record<K | 'ruleId', number>>, { maxLength: 8 });

const graphs: fc.Arbitrary<RuleGraph> = fc.record({
  rules: fc.uniqueArray(
    fc.record({ id, name: fc.constant('r'), type: fc.integer({ min: 0, max: 1 }), timeZoneIds: fc.subarray([1, 2]) }),
    { selector: (r) => r.id },
  ),
  userRules: link('userId'),
  userGroups: fc.array(fc.record({ userId: id, groupId: id }), { maxLength: 8 }),
  groupRules: link('groupId'),
  portalRules: link('portalId'),
  areaRules: link('areaId'),
  portals: fc.constant([{ id: 1, areaToId: 2 }]),
  timeZones: fc.constant(new Map([[1, [span()]], [2, [span({ end: 10 })]]])),
  holidays: fc.constant([]),
});

const subject = { id: 1, beginTime: 0, endTime: 0 };

describe('evaluateAccess', () => {
  it('grants only with an active permission rule and no active block rule', () => {
    fc.assert(
      fc.property(graphs, (graph) => {
        const decision = evaluateAccess(graph, subject, 1, MONDAY + 3600);
        const active = decision.trace.filter((r) => r.active);
        const blocked = active.some((r) => r.type === 0);
        expect(decision.granted).toBe(!blocked && active.some((r) => r.type === 1));
        expect(decision.ruleIds).toEqual(active.filter((r) => r.type === (blocked ? 0 : 1)).map((r) => r.rule_id));
      }),
    );
  });

  it('considers only rules linked to the user and to the portal', () => {
    fc.assert(
      fc.property(graphs, (graph) => {
        const groups = graph.userGroups.filter((g) => g.userId === 1).map((g) => g.groupId);
        for (const rule of evaluateAccess(graph, subject, 1, MONDAY).trace) {
          expect(
            graph.userRules.some((r) => r.userId === 1 && r.ruleId === rule.rule_id) ||
              graph.groupRules.some((r) => groups.includes(r.groupId) && r.ruleId === rule.rule_id),
          ).toBe(true);
          expect(
            graph.portalRules.some((r) => r.portalId === 1 && r.ruleId === rule.rule_id) ||
              graph.areaRules.some((r) => r.areaId === 2 && r.ruleId === rule.rule_id),
          ).toBe(true);
        }
      }),
    );
  });

  it('denies a user outside the validity window whatever the rules say', () => {
    fc.assert(
      fc.property(graphs, (graph) => {
        expect(evaluateAccess(graph, { ...subject, beginTime: MONDAY + 1 }, 1, MONDAY).reason).toBe('not_yet_valid');
        expect(evaluateAccess(graph, { ...subject, endTime: MONDAY - 1 }, 1, MONDAY).reason).toBe('expired');
      }),
    );
  });
});

describe('time evaluation', () => {
  it('includes both ends of a window', () => {
    const window = span({ start: 3600, end: 7200 });
    expect([3599, 3600, 7200, 7201].map((s) => spanActive(window, MONDAY + s, null))).toEqual([false, true, true, false]);
  });

  it('follows the weekday flags', () => {
    const mondays = span({ weekdays: [false, true, false, false, false, false, false] });
    expect(spanActive(mondays, MONDAY, null)).toBe(true);
    expect(spanActive(mondays, MONDAY + 86_400, null)).toBe(false);
  });

  it('replaces the weekday by the holiday group, repeating yearly when asked', () => {
    const holiday = { start: Date.UTC(2020, 11, 31) / 1000, end: Date.UTC(2021, 0, 1) / 1000 + 86_399, groups: [false, true, false], repeats: true };
    const weekdays = span();
    const holidays = span({ weekdays: allWeek.map(() => false), holidays: [false, true, false] });
    expect(timeZoneActive([weekdays], [holiday], MONDAY)).toBe(false);
    expect(timeZoneActive([holidays], [holiday], MONDAY)).toBe(true);
    expect(timeZoneActive([weekdays], [{ ...holiday, repeats: false }], MONDAY)).toBe(true);
  });
});

describe('special cases', () => {
  it('antipassback blocks within the timeout only', () => {
    expect(antipassbackBlocks(100, 159, 1)).toBe(true);
    expect(antipassbackBlocks(100, 160, 1)).toBe(false);
    expect(antipassbackBlocks(null, 160, 1)).toBe(false);
    expect(antipassbackBlocks(100, 100, 0)).toBe(false);
  });

  it('requires a mask only in mode 1', () => {
    expect([0, 1, 2].map((mode) => maskDenies(mode, false))).toEqual([false, true, false]);
  });

  it('two-person compatibility is one-way', () => {
    const table = [{ groupId: 1, compatibleGroupId: 2 }];
    expect([...secondPersonGroups([1], table)]).toEqual([2]);
    expect(secondPersonGroups([2], table).size).toBe(0);
  });
});
