import { tzOffset } from "@date-fns/tz";

const eastern = "America/New_York";
const nearbyDayMs = 24 * 60 * 60 * 1000;
const wallTimePattern = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?$/;

type EasternSchedule =
  | { ok: true; iso: string }
  | { ok: false; reason: "invalid" | "nonexistent" | "ambiguous" };

function offsetAt(instant: number) {
  return Math.round(tzOffset(eastern, new Date(instant)) * 60_000);
}

export function parseEasternSchedule(local: string): EasternSchedule {
  const match = wallTimePattern.exec(local);
  if (!match || match[1].startsWith("0000-")) return { ok: false, reason: "invalid" };

  const [, minute, seconds = "00", fraction = ""] = match;
  const wall = minute + ":" + seconds;
  const wallMs = Date.parse(wall + "Z");
  if (!Number.isFinite(wallMs) || new Date(wallMs).toISOString().slice(0, 19) !== wall)
    return { ok: false, reason: "invalid" };

  // Inspect both sides of an Eastern offset transition and round-trip each candidate.
  const offsets = new Set(
    [wallMs - nearbyDayMs, wallMs, wallMs + nearbyDayMs].map(offsetAt),
  );
  const matches = [...offsets]
    .map((offset) => wallMs - offset)
    .filter((instant) => instant + offsetAt(instant) === wallMs);
  if (matches.length === 0) return { ok: false, reason: "nonexistent" };
  if (matches.length > 1) return { ok: false, reason: "ambiguous" };

  const instant = new Date(matches[0]).toISOString();
  if (!/^\d{4}-/.test(instant)) return { ok: false, reason: "invalid" };
  return { ok: true, iso: instant.slice(0, -4) + fraction.padEnd(3, "0") + "Z" };
}
