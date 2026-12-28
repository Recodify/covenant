const unknown = 'Unknown';
const absolute = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const units = [['year', 31557600], ['month', 2629800], ['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]];

function formatTime(value, mode, now = Date.now()) {
  if (typeof value !== 'number' || !Number.isFinite(new Date(value).getTime())) return unknown;
  if (mode === 'iso') return new Date(value).toISOString();
  if (mode !== 'relative') return absolute.format(value);
  const seconds = (value - now) / 1000;
  const [unit, size] = units.find(([, size]) => Math.abs(seconds) >= size) || units.at(-1);
  return relative.format(Math.trunc(seconds / size), unit);
}

function formatDuration(value) {
  if (typeof value !== 'number') return unknown;
  if (!value) return '0 sec';
  if (value < 1000) return '<1 sec';
  const [unit, size] = units.find(([, size]) => value / 1000 >= size);
  return new Intl.NumberFormat(undefined, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: 1 }).format(value / 1000 / size);
}
globalThis.OrganiserFormat = { formatTime, formatDuration, unknown };
