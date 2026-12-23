/** The app stores a daily schedule as a cron string. People pick a time instead. */
export function cronToTime(cron: string): string | null {
  const m = cron.trim().match(/^(\d{1,2}) (\d{1,2}) \* \* \*$/);
  if (!m || Number(m[1]) > 59 || Number(m[2]) > 23) return null;
  return `${m[2].padStart(2, '0')}:${m[1].padStart(2, '0')}`;
}

export function timeToCron(time: string): string {
  const [h, m] = time.split(':').map(Number);
  return `${m} ${h} * * *`;
}
