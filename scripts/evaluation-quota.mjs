// Quota helpers for the live evaluation. The research function allows QUOTA_PER_HOUR_DEFAULT requests per
// account per clock hour (consume_research_quota: fixed window, date_trunc('hour', now())) and its HTTP 429
// carries no Retry-After header, so the runner has to keep its own ledger and know when the window resets.
export const HOUR_MS = 3_600_000;
export const QUOTA_PER_HOUR_DEFAULT = 30;

export const windowStartMs = nowMs => Math.floor(nowMs / HOUR_MS) * HOUR_MS;
export const msUntilNextWindow = nowMs => windowStartMs(nowMs) + HOUR_MS - nowMs;

/** Retry-After as delay-seconds or an HTTP date. Returns milliseconds (>= 0) or null when absent/invalid. */
export function parseRetryAfter(value, nowMs = Date.now()) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (/^\d+(\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000);
  const at = Date.parse(text);
  return Number.isFinite(at) ? Math.max(0, at - nowMs) : null;
}

/** Exponential backoff with equal jitter: half the capped exponential step plus a random half. */
export function computeBackoffMs(attempt, {baseMs = 2_000, capMs = 60_000, random = Math.random} = {}) {
  const step = Math.min(capMs, baseMs * 2 ** Math.max(0, attempt - 1));
  return Math.round(step / 2 + random() * (step / 2));
}

/**
 * Research requests this account has already spent in the current quota window, rebuilt from the
 * checkpoint's per-attempt history. An attempt counts when it reached the research function
 * (latency_ms recorded) and was not itself rejected with HTTP 429, which does not consume quota.
 * Failed or timed-out requests count because the server spends quota before it does any work.
 */
export function countRequestsInWindow(report, nowMs) {
  const start = windowStartMs(nowMs);
  let used = 0;
  for (const row of report?.results || []) {
    const attempts = Array.isArray(row.attempt_history) ? row.attempt_history : Array.isArray(row.attempts) ? row.attempts : [];
    for (const attempt of attempts) {
      const at = Date.parse(attempt?.at);
      if (!Number.isFinite(at) || at < start || at >= start + HOUR_MS) continue;
      if (attempt.latency_ms === null || attempt.latency_ms === undefined) continue;
      if (attempt.status === 429) continue;
      used++;
    }
  }
  return used;
}
