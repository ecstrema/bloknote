/** Date like "Mar 7, 2026" (locale-aware), for timestamps shown in lists. */
export function formatDate(date: Date | number | string): string {
  return new Date(date).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** Weekday with the day like "Mon, Mar 7", for the daily forecast. */
export function formatWeekdayDate(date: string): string {
  return new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}
