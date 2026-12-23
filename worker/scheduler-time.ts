const WEEKDAY: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export interface ZoneParts {
  weekday: number;
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export interface RecurRule {
  days: number[];
  startMin: number;
  endMin: number;
}

export function isTimeZone(value: string): boolean {
  if (!value || value.length > 80) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

// Creating a formatter is far more expensive than using one; vote saves validate up to
// 2000 timestamps, so keep one formatter per zone for the life of the isolate.
const formatters = new Map<string, Intl.DateTimeFormat>();

function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = formatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    if (formatters.size > 200) formatters.clear();
    formatters.set(timeZone, fmt);
  }
  return fmt;
}

export function partsInZone(ms: number, timeZone: string): ZoneParts {
  const fmt = zoneFormatter(timeZone);
  const map: Record<string, string> = {};
  for (const part of fmt.formatToParts(new Date(ms))) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  return {
    weekday: WEEKDAY[map.weekday ?? ""] ?? 0,
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
  };
}

export function zonedLocalToUtcMs(local: string, timeZone: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59
  ) {
    return null;
  }
  const wanted = Date.UTC(year, month - 1, day, hour, minute, 0);
  let guess = wanted;
  for (let i = 0; i < 4; i++) {
    const parts = partsInZone(guess, timeZone);
    const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, 0);
    guess += wanted - asUtc;
  }
  return guess;
}

export function generateSlots(
  startMs: number,
  endMs: number,
  slotMinutes: number,
  recur: RecurRule | null,
  timeZone: string,
): string[] {
  const step = slotMinutes * 60_000;
  const slots: string[] = [];
  for (let t = startMs; t < endMs; t += step) {
    if (recur) {
      const parts = partsInZone(t, timeZone);
      if (!recur.days.includes(parts.weekday)) continue;
      const minutes = parts.hour * 60 + parts.minute;
      if (minutes < recur.startMin || minutes >= recur.endMin) continue;
    }
    slots.push(new Date(t).toISOString());
    if (slots.length > 2000) break;
  }
  return slots;
}

export function parseHm(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}
