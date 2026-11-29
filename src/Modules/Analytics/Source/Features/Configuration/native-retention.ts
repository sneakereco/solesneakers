export type NativeRetentionPolicy = { months: number | null; retainedFrom: string };

export function readNativeRetentionPolicy(
  env: Record<string, string | undefined>,
): NativeRetentionPolicy | null {
  const months = env.POSTHOG_NATIVE_RETENTION_MONTHS;
  const from = env.POSTHOG_NATIVE_RETAINED_FROM;
  if (
    typeof from !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(from)
  )
    return null;
  // Deployment checks import this before npm install. Keep validation dependency-free
  // and reject calendar overflow that Date would otherwise normalize.
  const instant = new Date(from);
  if (
    !Number.isFinite(instant.getTime()) ||
    instant.toISOString().slice(0, 19) !== from.slice(0, 19)
  )
    return null;
  if (months === "none") return { months: null, retainedFrom: from };
  if (!months || !/^[1-9][0-9]{0,3}$/.test(months) || Number(months) > 1200) return null;
  return { months: Number(months), retainedFrom: from };
}

export function rollingNativeRetentionFloor(now: Date, months: number) {
  // The provider retention window is scoped in UTC.
  const floor = new Date(now);
  floor.setUTCDate(1);
  floor.setUTCMonth(floor.getUTCMonth() - months);
  const lastDay = new Date(Date.UTC(floor.getUTCFullYear(), floor.getUTCMonth() + 1, 0));
  if (now.getUTCDate() > lastDay.getUTCDate()) {
    // Preserve the expired portion at clamped midnights, like the legacy SQL floor.
    return lastDay.toISOString().slice(0, 10) + "T23:59:59.999999Z";
  }
  floor.setUTCDate(now.getUTCDate());
  return floor.toISOString();
}
