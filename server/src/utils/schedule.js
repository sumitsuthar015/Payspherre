const IST_OFFSET = 330 * 60_000;

const istParts = (date) => {
  const shifted = new Date(date.getTime() + IST_OFFSET);
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth(), day: shifted.getUTCDate() };
};

export function nextMandateDate(now, dayOfMonth) {
  const { year, month } = istParts(now);
  let date = new Date(Date.UTC(year, month, dayOfMonth) - IST_OFFSET);
  if (date <= now) date = new Date(Date.UTC(year, month + 1, dayOfMonth) - IST_OFFSET);
  return date;
}

export function mandatePeriod(dueAt) {
  const { year, month } = istParts(dueAt);
  return `${year}-${String(month + 1).padStart(2, '0')}`;
}

export function istMidnight(now = new Date()) {
  const DAY = 86_400_000;
  return new Date(Math.floor((now.getTime() + IST_OFFSET) / DAY) * DAY - IST_OFFSET);
}
