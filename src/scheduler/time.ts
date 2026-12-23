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

export function detectTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

// Building an Intl.DateTimeFormat costs ~0.1ms and the calendar grids convert thousands
// of timestamps per render, so formatters and conversion results are cached.
const CACHE_LIMIT = 50_000;
const partsFormatters = new Map<string, Intl.DateTimeFormat>();
const partsCache = new Map<string, ZoneParts>();

function remember<V>(cache: Map<string, V>, key: string, value: V): V {
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(key, value);
  return value;
}

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = partsFormatters.get(timeZone);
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
    partsFormatters.set(timeZone, fmt);
  }
  return fmt;
}

export function partsInZone(iso: string, timeZone: string): ZoneParts {
  const cacheKey = `${timeZone}|${iso}`;
  const cached = partsCache.get(cacheKey);
  if (cached) return cached;
  const map: Record<string, string> = {};
  for (const part of partsFormatter(timeZone).formatToParts(new Date(iso))) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  return remember(partsCache, cacheKey, {
    weekday: WEEKDAY[map.weekday ?? ""] ?? 0,
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
  });
}

export function dateKey(parts: ZoneParts): string {
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

const slotFormatters = new Map<string, Intl.DateTimeFormat>();

export function formatSlot(iso: string, timeZone: string): string {
  let fmt = slotFormatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
    slotFormatters.set(timeZone, fmt);
  }
  return fmt.format(new Date(iso));
}

export function formatDay(isoDate: string, timeZone: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const utc = Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1, 12);
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(new Date(utc));
}

const HOUR_FMT = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
const HOUR_ONLY_FMT = new Intl.DateTimeFormat("en-US", { hour: "numeric", timeZone: "UTC" });
const hourLabels = new Map<string, string>();

function hourLabel(fmt: Intl.DateTimeFormat, key: string, hour: number, minute: number): string {
  const cached = hourLabels.get(key);
  if (cached) return cached;
  const label = fmt.format(new Date(Date.UTC(2020, 0, 1, hour, minute)));
  hourLabels.set(key, label);
  return label;
}

export function formatHour(hour: number, minute: number): string {
  return hourLabel(HOUR_FMT, `l${hour}:${minute}`, hour, minute);
}

export function formatHourShort(hour: number, minute: number): string {
  return hourLabel(minute ? HOUR_FMT : HOUR_ONLY_FMT, `s${hour}:${minute}`, hour, minute);
}

const POLL_COLORS = ["#7cc4ff", "#ffb547", "#ff8f7a", "#9be7a8", "#d4b3ff", "#7ad7d1", "#ffc766"];

export function pollColor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return POLL_COLORS[hash % POLL_COLORS.length] ?? "#7cc4ff";
}

export function eventColor(poll: { id: string; color?: string | null }): string {
  return poll.color && /^#[0-9a-fA-F]{6}$/.test(poll.color) ? poll.color : pollColor(poll.id);
}

export function dayHourRange(
  slots: string[],
  day: string,
  zone: string,
  slotMinutes: number,
): string | null {
  const daySlots = slots
    .filter((slot) => dateKey(partsInZone(slot, zone)) === day)
    .sort();
  if (daySlots.length === 0) return null;
  const first = partsInZone(daySlots[0] ?? "", zone);
  const lastStart = new Date(daySlots[daySlots.length - 1] ?? "").getTime() + slotMinutes * 60_000;
  const last = partsInZone(new Date(lastStart).toISOString(), zone);
  return `${formatHourShort(first.hour, first.minute)}–${formatHourShort(last.hour, last.minute)}`;
}

export function localInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const localToUtcCache = new Map<string, number | null>();

export function zonedLocalToUtcMs(local: string, timeZone: string): number | null {
  const cacheKey = `${timeZone}|${local}`;
  const cached = localToUtcCache.get(cacheKey);
  if (cached !== undefined) return cached;
  return remember(localToUtcCache, cacheKey, computeZonedLocalToUtcMs(local, timeZone));
}

function computeZonedLocalToUtcMs(local: string, timeZone: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const wanted = Date.UTC(year, month - 1, day, hour, minute, 0);
  let guess = wanted;
  for (let i = 0; i < 4; i++) {
    const parts = partsInZone(new Date(guess).toISOString(), timeZone);
    const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, 0);
    guess += wanted - asUtc;
  }
  return guess;
}

export function localHourKey(day: string, hour: number): string {
  return `${day}T${String(hour).padStart(2, "0")}:00`;
}

export function hourSlotIso(day: string, hour: number, timeZone: string): string | null {
  const ms = zonedLocalToUtcMs(localHourKey(day, hour), timeZone);
  return ms == null ? null : new Date(ms).toISOString();
}

export const ZONE_CHOICES = [
  "UTC",
  "America/Los_Angeles",
  "America/Denver",
  "America/Chicago",
  "America/New_York",
  "America/Sao_Paulo",
  "Europe/London",
  "Europe/Paris",
  "Europe/Berlin",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Shanghai",
  "Asia/Tokyo",
  "Australia/Sydney",
  "Pacific/Auckland",
];

export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function addDays(key: string, amount: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const date = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + amount));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

export function addMonths(key: string, amount: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const date = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1 + amount, 1));
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  const day = Math.min(d ?? 1, last);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function weekStart(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  const date = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
  return addDays(key, -date.getUTCDay());
}

export function monthCells(year: number, month: number): (number | null)[] {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells: (number | null)[] = [];
  for (let i = 0; i < first; i++) cells.push(null);
  for (let d = 1; d <= days; d++) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

export function monthTitle(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y ?? 2026, (m ?? 1) - 1, 1)));
}

export function discordStamp(iso: string, style: "F" | "f" | "R" | "t" = "F"): string {
  return `<t:${Math.floor(new Date(iso).getTime() / 1000)}:${style}>`;
}

export function icsStamp(iso: string): string {
  return new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

export function googleCalendarUrl(title: string, startIso: string, slotMinutes: number): string {
  const start = icsStamp(startIso);
  const end = icsStamp(new Date(new Date(startIso).getTime() + slotMinutes * 60_000).toISOString());
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: title,
    dates: `${start}/${end}`,
  });
  return `https://calendar.google.com/calendar/render?${params}`;
}

export function buildIcs(title: string, startIso: string, slotMinutes: number): string {
  const start = icsStamp(startIso);
  const end = icsStamp(new Date(new Date(startIso).getTime() + slotMinutes * 60_000).toISOString());
  const stamp = icsStamp(new Date().toISOString());
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//minervasharp//pick-a-time//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${start}-${Math.random().toString(36).slice(2)}@minervasharp.com`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${start}`,
    `DTEND:${end}`,
    `SUMMARY:${title.replace(/\n/g, " ")}`,
    "BEGIN:VALARM",
    "TRIGGER:-PT30M",
    "ACTION:DISPLAY",
    `DESCRIPTION:${title.replace(/\n/g, " ")}`,
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}
