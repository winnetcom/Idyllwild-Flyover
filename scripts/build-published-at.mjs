/**
 * Build-time "Published … PT" stamp for the flyover start screen.
 * Always formats in America/Los_Angeles so every build updates automatically.
 *
 * @param {Date} [date]
 * @returns {string} e.g. "Published Dec 28, 2026 · 1:35 AM PT"
 */
export function formatPublishedAt(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(date);

  /** @type {Record<string, string>} */
  const byType = {};
  for (const part of parts) {
    if (part.type !== "literal") byType[part.type] = part.value;
  }

  const month = byType.month ?? "";
  const day = byType.day ?? "";
  const year = byType.year ?? "";
  const hour = byType.hour ?? "";
  const minute = byType.minute ?? "";
  const dayPeriod = byType.dayPeriod ?? "";

  return `Published ${month} ${day}, ${year} · ${hour}:${minute} ${dayPeriod} PT`;
}
