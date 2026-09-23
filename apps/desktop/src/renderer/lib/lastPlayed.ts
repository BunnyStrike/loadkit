/** "Just now", "40 min ago", "2 h ago", "Yesterday", then a short date ("Sep 19"). For the
 *  "last played" line on Home. `now` is injectable for tests. Unparseable input reads as null,
 *  so the caller shows nothing rather than a wrong time. */
export function formatLastPlayed(at: string, now: Date = new Date()): string | null {
  const t = Date.parse(at);
  if (Number.isNaN(t)) return null;
  const mins = Math.floor((now.getTime() - t) / 60_000);
  if (mins < 2) return 'Just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  const then = new Date(t);
  const sameDay = then.toDateString() === now.toDateString();
  if (sameDay || hours < 6) return `${hours} h ago`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (then.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return then.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
