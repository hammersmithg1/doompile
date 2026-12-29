// Only a bounded, public-to-the-owner subset of provider telemetry crosses
// the worker socket. No billing identifiers, user handles or raw CLI payloads.
function window(used, minutes, reset) {
  if (!Number.isFinite(used) || !Number.isInteger(minutes) || minutes <= 0 || minutes > 60 * 24 * 365)
    return null;
  const resetsAt =
    Number.isSafeInteger(reset) && reset > 0 ? (reset < 10000000000 ? reset * 1000 : reset) : undefined;
  return { used: Math.max(0, Math.min(100, used)), minutes, ...(resetsAt && { resetsAt }) };
}
export function codexLimits(data) {
  const limits = data?.rateLimitsByLimitId?.codex ?? data?.rateLimits;
  return [limits?.primary, limits?.secondary]
    .map((w) => window(w?.usedPercent, w?.windowDurationMins, w?.resetsAt))
    .filter(Boolean);
}
export function claudeLimits(event, previous = []) {
  const info = event?.rate_limit_info;
  const buckets = { five_hour: 300, seven_day: 10080 };
  const known = new Map(
    previous.filter((w) => !w.resetsAt || w.resetsAt > Date.now()).map((w) => [w.minutes, w]),
  );
  for (const [key, minutes] of Object.entries(buckets)) {
    const row = event?.rate_limits?.[key];
    const value =
      info?.rateLimitType === key && typeof info.utilization === "number"
        ? window(info.utilization * 100, minutes, info.resetsAt)
        : window(row?.used_percentage, minutes, row?.resets_at);
    if (value) known.set(minutes, value);
  }
  return [...known.values()].sort((a, b) => a.minutes - b.minutes);
}
