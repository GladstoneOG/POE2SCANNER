export function formatInt(val: number): string {
  if (!Number.isFinite(val)) return '—';
  return Math.round(val).toLocaleString();
}

export function formatPreset(val: number): string {
  if (val >= 1000 && val % 1000 === 0) return `${val / 1000}k`;
  return String(val);
}

export function formatDiv(val: number): string {
  if (!Number.isFinite(val)) return '—';
  if (Math.abs(val) >= 1000) return `${(val / 1000).toFixed(1)}k`;
  if (Math.abs(val) >= 100) return val.toFixed(1);
  if (Math.abs(val) >= 10) return val.toFixed(2);
  return val.toFixed(2);
}

export function formatPct(val: number | null | undefined, signed = false): string {
  if (val == null || !Number.isFinite(val)) return '—';
  const sign = signed && val > 0 ? '+' : '';
  if (Math.abs(val) >= 1000) return `${sign}${Math.round(val).toLocaleString()}%`;
  return `${sign}${val.toFixed(1)}%`;
}

export function formatRatio(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '—';
  if (val >= 1000) return Math.round(val).toLocaleString();
  if (val >= 10) return val.toFixed(2);
  if (val >= 1) return val.toFixed(3);
  if (val >= 0.01) return val.toFixed(4);
  return val.toExponential(2);
}

export function formatGold(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '0';
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1)}k`;
  return Math.round(val).toLocaleString();
}

export function formatCountdown(seconds: number): string {
  if (seconds <= 0) return 'STALE';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  if (m >= 60) {
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}m`;
  }
  return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
}

export function formatAge(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.floor(seconds))}s ago`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m ago`;
}

const WIB_TIME_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jakarta',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const WIB_DATETIME_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jakarta',
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatWibTime(unixSeconds: number): string {
  return `${WIB_TIME_FMT.format(new Date(unixSeconds * 1000))} WIB`;
}

export function formatWibDateTime(unixSeconds: number): string {
  return `${WIB_DATETIME_FMT.format(new Date(unixSeconds * 1000))} WIB`;
}
