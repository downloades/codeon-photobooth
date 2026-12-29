function getKstDayIndex(date: Date): number {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
  const [y, m, d] = parts.split("-").map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}

/**
 * Formats retention_until as D-N, D-Day, or D+N (supports 1,000+ days).
 * Returns null if retentionUntil is missing.
 */
export function formatRetentionDday(
  retentionUntil?: string | null,
  piiDeleted?: boolean,
): string | null {
  if (piiDeleted) return "파기됨";
  if (!retentionUntil) return null;
  const target = new Date(retentionUntil);
  if (Number.isNaN(target.getTime())) return null;
  const diff = getKstDayIndex(target) - getKstDayIndex(new Date());
  if (diff > 0) return `D-${diff}`;
  if (diff === 0) return "D-Day";
  return `D+${Math.abs(diff)}`;
}
