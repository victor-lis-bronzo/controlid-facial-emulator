/**
 * Access-rule and time evaluation (#132, #133). Pure.
 *
 * A rule applies to an attempt when it is linked to the user (directly or through
 * a group) AND to the portal (directly or through the area the portal leads to),
 * and one of its time zones is active (a rule without time zones always is).
 * Block rules (type 0) are evaluated before permission rules (type 1).
 *
 * Times are the device's wall clock carried as UTC, as `set_system_time` sets it.
 */

export interface TimeSpan {
  /** Seconds since midnight, both ends included. */
  start: number;
  end: number;
  /** Sunday first. */
  weekdays: readonly boolean[];
  /** `hol1` … `hol3`. */
  holidays: readonly boolean[];
}

export interface Holiday {
  /** Unix seconds, both ends included. */
  start: number;
  end: number;
  groups: readonly boolean[];
  repeats: boolean;
}

export interface Rule {
  id: number;
  name: string;
  type: number;
  timeZoneIds: number[];
}

export interface RuleGraph {
  rules: Rule[];
  userRules: { userId: number; ruleId: number }[];
  userGroups: { userId: number; groupId: number }[];
  groupRules: { groupId: number; ruleId: number }[];
  portalRules: { portalId: number; ruleId: number }[];
  areaRules: { areaId: number; ruleId: number }[];
  portals: { id: number; areaToId: number | null }[];
  timeZones: Map<number, TimeSpan[]>;
  holidays: Holiday[];
}

export interface Subject {
  id: number;
  /** Unix seconds; 0 = not checked. */
  beginTime: number;
  endTime: number;
}

export type DecisionReason =
  | 'allow_rule'
  | 'block_rule'
  | 'no_active_rule'
  | 'not_yet_valid'
  | 'expired';

export interface RuleTrace {
  rule_id: number;
  name: string;
  type: number;
  via: ('user' | 'group')[];
  active: boolean;
  time_zones: { id: number; active: boolean }[];
}

export interface RuleDecision {
  granted: boolean;
  reason: DecisionReason;
  /** The rules that decided: the active block rules, or else the active permission rules. */
  ruleIds: number[];
  trace: RuleTrace[];
}

const DAY = 86_400;

/** `MMDDhhmmss`-like position within a year, for holidays that repeat. */
function yearPosition(seconds: number): number {
  const date = new Date(seconds * 1000);
  return (
    (date.getUTCMonth() * 32 + date.getUTCDate()) * DAY +
    (((seconds % DAY) + DAY) % DAY)
  );
}

/** The holiday groups in force at `now`, or `null` on an ordinary day. */
export function holidayGroups(holidays: Holiday[], now: number): boolean[] | null {
  const groups = [false, false, false];
  let any = false;
  for (const holiday of holidays) {
    let within: boolean;
    if (holiday.repeats) {
      const [from, to, at] = [holiday.start, holiday.end, now].map(yearPosition) as [number, number, number];
      // A repeating holiday may cross the new year.
      within = from <= to ? at >= from && at <= to : at >= from || at <= to;
    } else {
      within = now >= holiday.start && now <= holiday.end;
    }
    if (within) {
      holiday.groups.forEach((member, index) => {
        if (member) {
          groups[index] = true;
          any = true;
        }
      });
    }
  }
  // A holiday that belongs to no group changes nothing.
  return any ? groups : null;
}

/** On a holiday only the `hol*` flags count; otherwise only the weekday flags. */
export function spanActive(span: TimeSpan, now: number, holiday: boolean[] | null): boolean {
  const secondOfDay = ((now % DAY) + DAY) % DAY;
  if (secondOfDay < span.start || secondOfDay > span.end) {
    return false;
  }
  return holiday === null ?
      span.weekdays[new Date(now * 1000).getUTCDay()] === true
    : holiday.some((inForce, index) => inForce && span.holidays[index] === true);
}

export function timeZoneActive(spans: TimeSpan[], holidays: Holiday[], now: number): boolean {
  const holiday = holidayGroups(holidays, now);
  return spans.some((span) => spanActive(span, now, holiday));
}

/** Whether a rule's time criterion is met, with the detail per time zone. */
export function ruleTime(
  graph: Pick<RuleGraph, 'timeZones' | 'holidays'>,
  rule: Pick<Rule, 'timeZoneIds'>,
  now: number,
): { active: boolean; time_zones: { id: number; active: boolean }[] } {
  const time_zones = rule.timeZoneIds.map((id) => ({
    id,
    active: timeZoneActive(graph.timeZones.get(id) ?? [], graph.holidays, now),
  }));
  return { active: time_zones.length === 0 || time_zones.some((z) => z.active), time_zones };
}

export function evaluateAccess(
  graph: RuleGraph,
  user: Subject,
  portalId: number,
  now: number,
): RuleDecision {
  const denied = (reason: DecisionReason): RuleDecision => ({
    granted: false,
    reason,
    ruleIds: [],
    trace: [],
  });
  if (user.beginTime > 0 && now < user.beginTime) {
    return denied('not_yet_valid');
  }
  if (user.endTime > 0 && now > user.endTime) {
    return denied('expired');
  }

  const groups = new Set(graph.userGroups.filter((g) => g.userId === user.id).map((g) => g.groupId));
  const direct = new Set(graph.userRules.filter((r) => r.userId === user.id).map((r) => r.ruleId));
  const throughGroup = new Set(graph.groupRules.filter((r) => groups.has(r.groupId)).map((r) => r.ruleId));
  const area = graph.portals.find((p) => p.id === portalId)?.areaToId ?? null;
  const atPortal = new Set([
    ...graph.portalRules.filter((r) => r.portalId === portalId).map((r) => r.ruleId),
    ...graph.areaRules.filter((r) => area !== null && r.areaId === area).map((r) => r.ruleId),
  ]);

  const trace: RuleTrace[] = graph.rules
    .filter((rule) => atPortal.has(rule.id) && (direct.has(rule.id) || throughGroup.has(rule.id)))
    .map((rule) => ({
      rule_id: rule.id,
      name: rule.name,
      type: rule.type,
      via: [
        ...(direct.has(rule.id) ? (['user'] as const) : []),
        ...(throughGroup.has(rule.id) ? (['group'] as const) : []),
      ],
      ...ruleTime(graph, rule, now),
    }));

  const active = (type: number): number[] =>
    trace.filter((r) => r.active && r.type === type).map((r) => r.rule_id);
  const blocking = active(0);
  if (blocking.length > 0) {
    return { granted: false, reason: 'block_rule', ruleIds: blocking, trace };
  }
  const allowing = active(1);
  return allowing.length > 0 ?
      { granted: true, reason: 'allow_rule', ruleIds: allowing, trace }
    : { granted: false, reason: 'no_active_rule', ruleIds: [], trace };
}
