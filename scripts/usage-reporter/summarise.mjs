// Pure helpers for the trusted usage reporter. Tested with fixtures; no network here.

/** UTC instant of the most recent midnight in America/Los_Angeles (Firestore's quota reset). */
export function pacificDayStart(now = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(fmt.formatToParts(now).map((x) => [x.type, x.value]));
  const sinceMidnightMs = ((Number(p.hour) * 60 + Number(p.minute)) * 60 + Number(p.second)) * 1000 + now.getUTCMilliseconds();
  return { quotaDay: `${p.year}-${p.month}-${p.day}`, start: new Date(now.getTime() - sinceMidnightMs) };
}

function points(series) {
  return (series?.timeSeries ?? []).flatMap((ts) => ts.points ?? []);
}
const val = (pt) => Number(pt?.value?.int64Value ?? pt?.value?.doubleValue ?? NaN);

/** Sum of DELTA operation counts within the quota day. Missing data → null (never zero). */
export function sumDeltas(series, dayStart) {
  const pts = points(series).filter((pt) => new Date(pt.interval?.endTime ?? 0) > dayStart);
  if (!pts.length) return null;
  const total = pts.reduce((s, pt) => s + (Number.isFinite(val(pt)) ? val(pt) : 0), 0);
  return Math.round(total);
}

/** Latest gauge value (e.g. stored bytes) — never a sum across samples. */
export function latestGauge(series) {
  const pts = points(series).filter((pt) => Number.isFinite(val(pt)));
  if (!pts.length) return null;
  pts.sort((a, b) => new Date(b.interval?.endTime ?? 0) - new Date(a.interval?.endTime ?? 0));
  return val(pts[0]);
}

export function summarise({ reads, writes, deletes, stored }, now = new Date(), source = 'github-actions') {
  const { quotaDay, start } = pacificDayStart(now);
  const notes = ['Cloud Monitoring metrics can lag by several minutes and may differ from billing.'];
  const storedBytes = latestGauge(stored);
  if (storedBytes === null) notes.push('Stored size not reported yet (sampled about daily).');
  notes.push('Outbound transfer is not available from this reporter; see Firebase console › Usage.');
  return {
    schemaVersion: 1,
    source,
    checkedAtMs: now.getTime(),
    quotaDay,
    reads: sumDeltas(reads, start),
    writes: sumDeltas(writes, start),
    deletes: sumDeltas(deletes, start),
    storedBytes,
    egressBytesMonth: null,
    notes,
  };
}
