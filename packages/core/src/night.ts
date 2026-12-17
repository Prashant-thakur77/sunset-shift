/** When the night runs, as in `config/nightly.json`. */
export interface NightWindow {
  timezone: string;
  /** `HH:MM`, local time. */
  start: string;
  /** `HH:MM`, local time. */
  end: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** `HH:MM` as minutes after midnight. */
export function parseClock(text: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(text);
  const hours = Number(match?.[1]);
  const minutes = Number(match?.[2]);
  if (match === null || hours > 23 || minutes > 59) throw new Error(`${text} is not HH:MM`);
  return hours * 60 + minutes;
}

interface WallClock {
  date: string;
  minutes: number;
  /** The wall-clock time read as if it were UTC, in ms. */
  asUtcMs: number;
}

function wallClock(at: Date, timeZone: string): WallClock {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value ?? "0");
  const [year, month, day, hour, minute, second] = [
    part("year"),
    part("month"),
    part("day"),
    part("hour"),
    part("minute"),
    part("second"),
  ];
  return {
    date: `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    minutes: hour * 60 + minute,
    asUtcMs: Date.UTC(year, month - 1, day, hour, minute, second),
  };
}

function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The date of the night that `now` belongs to: the local date, in the configured time zone, on which
 * the night started. When the night wraps past midnight, a time before its end belongs to the evening
 * before, so 02:00 on the 23rd is the night of the 22nd.
 */
export function epochDate(now: Date, night: NightWindow): string {
  const local = wallClock(now, night.timezone);
  const start = parseClock(night.start);
  const end = parseClock(night.end);
  if (end <= start && local.minutes < end) return shiftDate(local.date, -1);
  return local.date;
}

/** The instant the night of an epoch ends: the `end` clock on the epoch's date, or the next date when the night wraps past midnight. */
export function nightEnd(epoch: string, night: NightWindow): Date {
  const wraps = parseClock(night.end) <= parseClock(night.start);
  const endDate = wraps ? shiftDate(epoch, 1) : epoch;
  return nightStart(endDate, { ...night, start: night.end });
}

/** The instant the night of an epoch starts, in the configured time zone. */
export function nightStart(epoch: string, night: NightWindow): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(epoch) || Number.isNaN(Date.parse(`${epoch}T00:00:00Z`))) {
    throw new Error(`epoch ${epoch} is not a YYYY-MM-DD date`);
  }
  const wanted = Date.parse(`${epoch}T00:00:00Z`) + parseClock(night.start) * 60_000;
  // Start from the wall-clock time read as UTC, then correct by the zone's offset twice so a guess on
  // the other side of a daylight-saving change settles.
  let guess = wanted;
  for (let i = 0; i < 2; i++) {
    guess += wanted - wallClock(new Date(guess), night.timezone).asUtcMs;
  }
  return new Date(guess);
}
