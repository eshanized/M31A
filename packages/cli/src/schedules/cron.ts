/**
 * Minimal, dependency-free 5-field cron parser and deterministic next-run
 * calculator. All computation is in UTC so results are reproducible in tests
 * and independent of the host timezone.
 *
 * Supported syntax per field: `*`, `?` (day fields), lists (`1,2,3`), ranges
 * (`1-5`), steps (star-slash-5, `1-10/2`, `3/5`). Day-of-week accepts 0-7
 * where both 0 and 7 mean Sunday.
 */
export interface CronExpression {
  source: string;
  minutes: number[];
  hours: number[];
  daysOfMonth: number[];
  months: number[];
  daysOfWeek: number[];
  domWildcard: boolean;
  dowWildcard: boolean;
}

interface FieldBounds {
  min: number;
  max: number;
  allowQuestion: boolean;
}

const MINUTE_BOUNDS: FieldBounds = { min: 0, max: 59, allowQuestion: false };
const HOUR_BOUNDS: FieldBounds = { min: 0, max: 23, allowQuestion: false };
const DOM_BOUNDS: FieldBounds = { min: 1, max: 31, allowQuestion: true };
const MONTH_BOUNDS: FieldBounds = { min: 1, max: 12, allowQuestion: false };
const DOW_BOUNDS: FieldBounds = { min: 0, max: 7, allowQuestion: true };

/**
 * Guard against expressions that can never match (e.g. February 31st).
 * Covers 8+ years so valid leap-day schedules (Feb 29 across a century
 * non-leap year such as 2096 -> 2104) always resolve cleanly.
 */
const MAX_MINUTES_TO_SCAN = 9 * 366 * 24 * 60;

function range(start: number, end: number, step: number): number[] {
  const values: number[] = [];
  for (let value = start; value <= end; value += step) {
    values.push(value);
  }
  return values;
}

function parseField(
  raw: string,
  bounds: FieldBounds,
): {
  values: number[];
  wildcard: boolean;
} {
  const field = raw.trim();
  if (!field) {
    throw new Error('cron field cannot be empty');
  }
  const parts = field.split('/');
  if (parts.length > 2) {
    throw new Error(`invalid cron field "${field}"`);
  }
  const stepText = parts[1];
  let step = 1;
  if (stepText !== undefined) {
    if (!/^\d+$/.test(stepText)) {
      throw new Error(`invalid cron step "${stepText}"`);
    }
    step = Number.parseInt(stepText, 10);
    if (step < 1) {
      throw new Error(`cron step must be >= 1, got "${stepText}"`);
    }
  }
  const base = parts[0] ?? '';
  const wildcard = base === '*' || (bounds.allowQuestion && base === '?');
  const values: number[] = [];

  if (wildcard) {
    values.push(...range(bounds.min, bounds.max, step));
  } else {
    for (const component of base.split(',')) {
      const token = component.trim();
      if (!token) {
        throw new Error(`invalid cron field "${field}"`);
      }
      const rangeMatch = /^(\d+)-(\d+)$/.exec(token);
      if (rangeMatch) {
        const start = Number.parseInt(rangeMatch[1] ?? '', 10);
        const end = Number.parseInt(rangeMatch[2] ?? '', 10);
        if (start > end) {
          throw new Error(`invalid cron range "${token}"`);
        }
        if (
          !Number.isInteger(start) ||
          !Number.isInteger(end) ||
          start < bounds.min ||
          end > bounds.max
        ) {
          throw new Error(
            `cron range "${token}" outside ${bounds.min}-${bounds.max} in "${field}"`,
          );
        }
        for (let value = start; value <= end; value += step) {
          values.push(value);
        }
        continue;
      }
      if (!/^\d+$/.test(token)) {
        throw new Error(`invalid cron value "${token}"`);
      }
      const value = Number.parseInt(token, 10);
      if (
        !Number.isInteger(value) ||
        value < bounds.min ||
        value > bounds.max
      ) {
        throw new Error(
          `cron value ${value} outside ${bounds.min}-${bounds.max} in "${field}"`,
        );
      }
      if (stepText !== undefined) {
        // e.g. "3/5" means 3, 8, 13, ... up to the field maximum.
        for (let v = value; v <= bounds.max; v += step) {
          values.push(v);
        }
      } else {
        values.push(value);
      }
    }
  }

  for (const value of values) {
    if (!Number.isInteger(value) || value < bounds.min || value > bounds.max) {
      throw new Error(
        `cron value ${value} outside ${bounds.min}-${bounds.max} in "${field}"`,
      );
    }
  }
  return { values: [...new Set(values)].sort((a, b) => a - b), wildcard };
}

export function parseCron(expression: string): CronExpression {
  const source = expression.trim();
  const fields = source.split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(
      `cron expression must have 5 fields (minute hour day month weekday), got "${expression}"`,
    );
  }
  const minute = parseField(fields[0] ?? '', MINUTE_BOUNDS);
  const hour = parseField(fields[1] ?? '', HOUR_BOUNDS);
  const dom = parseField(fields[2] ?? '', DOM_BOUNDS);
  const month = parseField(fields[3] ?? '', MONTH_BOUNDS);
  const dow = parseField(fields[4] ?? '', DOW_BOUNDS);

  const daysOfWeek = [
    ...new Set(dow.values.map((day) => (day === 7 ? 0 : day))),
  ].sort((a, b) => a - b);

  return {
    source,
    minutes: minute.values,
    hours: hour.values,
    daysOfMonth: dom.values,
    months: month.values,
    daysOfWeek,
    domWildcard: dom.wildcard,
    dowWildcard: dow.wildcard,
  };
}

function matchesDay(expr: CronExpression, cursor: Date): boolean {
  const dayOfMonth = cursor.getUTCDate();
  const dayOfWeek = cursor.getUTCDay();
  const domMatch = expr.daysOfMonth.includes(dayOfMonth);
  const dowMatch = expr.daysOfWeek.includes(dayOfWeek);

  // Standard cron semantics: when both day fields are restricted, either may
  // match; when one is a wildcard, only the restricted field applies.
  if (!expr.domWildcard && !expr.dowWildcard) {
    return domMatch || dowMatch;
  }
  if (!expr.domWildcard) {
    return domMatch;
  }
  if (!expr.dowWildcard) {
    return dowMatch;
  }
  return true;
}

/** First scheduled instant strictly after `after`, computed in UTC. */
export function nextRunAfter(expr: CronExpression, after: Date | number): Date {
  const base =
    after instanceof Date ? new Date(after.getTime()) : new Date(after);
  if (Number.isNaN(base.getTime())) {
    throw new Error('invalid "after" date');
  }
  const cursor = new Date(base.getTime());
  cursor.setUTCSeconds(0, 0);
  cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);

  for (let scanned = 0; scanned < MAX_MINUTES_TO_SCAN; scanned++) {
    if (
      expr.months.includes(cursor.getUTCMonth() + 1) &&
      matchesDay(expr, cursor) &&
      expr.hours.includes(cursor.getUTCHours()) &&
      expr.minutes.includes(cursor.getUTCMinutes())
    ) {
      return new Date(cursor.getTime());
    }
    cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
  }
  throw new Error(`cron expression "${expr.source}" has no upcoming run`);
}

export function nextRunAfterPattern(
  pattern: string,
  after: Date | number,
): Date {
  return nextRunAfter(parseCron(pattern), after);
}
