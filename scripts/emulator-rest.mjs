// Minimal REST helpers for the LOCAL Firebase emulators only.
// Every function refuses non-demo project IDs and non-local hosts so it can never touch production.

const LOCAL = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function assertDemoTarget(projectId, ...hosts) {
  if (!/^demo-[a-z0-9-]+$/.test(projectId)) throw new Error(`Refusing to run against non-demo project "${projectId}".`);
  for (const h of hosts) {
    const host = String(h).replace(/:\d+$/, '');
    if (!LOCAL.has(host)) throw new Error(`Refusing to run against non-local emulator host "${h}".`);
  }
}

const owner = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };

export async function waitFor(url, timeoutMs = 90_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      await fetch(url);
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  return false;
}

// ---------- Auth emulator ----------
export async function createUser(authHost, projectId, user) {
  assertDemoTarget(projectId, authHost);
  const res = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts`, {
    method: 'POST',
    headers: owner,
    body: JSON.stringify({ localId: user.uid, email: user.email, password: user.password, displayName: user.displayName, emailVerified: true }),
  });
  if (!res.ok) {
    const body = await res.text();
    if (body.includes('DUPLICATE') || body.includes('EXISTS')) return false;
    throw new Error(`Could not create demo user ${user.email}: ${body}`);
  }
  return true;
}

export async function clearAuth(authHost, projectId) {
  assertDemoTarget(projectId, authHost);
  await fetch(`http://${authHost}/emulator/v1/projects/${projectId}/accounts`, { method: 'DELETE' });
}

// ---------- Firestore emulator ----------
const base = (fsHost, projectId) => `http://${fsHost}/v1/projects/${projectId}/databases/(default)/documents`;

export function encode(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encode) } };
  if (typeof v === 'object') return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encode(x)])) } };
  throw new Error(`Cannot encode ${typeof v}`);
}

/** Writes documents with rules bypassed (owner token). `serverTime` fields get REQUEST_TIME. */
export async function commit(fsHost, projectId, docs) {
  assertDemoTarget(projectId, fsHost);
  for (let i = 0; i < docs.length; i += 450) {
    const writes = docs.slice(i, i + 450).map(({ path, data, serverTime = [] }) => {
      const fields = Object.fromEntries(Object.entries(data).filter(([k]) => !serverTime.includes(k)).map(([k, v]) => [k, encode(v)]));
      return {
        update: { name: `projects/${projectId}/databases/(default)/documents/${path}`, fields },
        updateTransforms: serverTime.map((fieldPath) => ({ fieldPath, setToServerValue: 'REQUEST_TIME' })),
      };
    });
    const res = await fetch(`${base(fsHost, projectId)}:commit`, { method: 'POST', headers: owner, body: JSON.stringify({ writes }) });
    if (!res.ok) throw new Error(`Seed commit failed: ${await res.text()}`);
  }
}

export async function getDocRaw(fsHost, projectId, path) {
  assertDemoTarget(projectId, fsHost);
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  const res = await fetch(`${base(fsHost, projectId)}/${encoded}`, { headers: owner });
  return res.ok ? res.json() : null;
}

export async function clearFirestore(fsHost, projectId) {
  assertDemoTarget(projectId, fsHost);
  // Large emulator databases can take minutes to clear: no client-side timeout (fetch's
  // default header timeout would abort the request).
  const { request } = await import('node:http');
  const [hostname, port] = fsHost.split(':');
  await new Promise((resolve, reject) => {
    const req = request({ hostname, port: Number(port), method: 'DELETE', path: `/emulator/v1/projects/${projectId}/databases/(default)/documents`, timeout: 0 }, (res) => {
      res.resume();
      res.on('end', () => (res.statusCode && res.statusCode < 300 ? resolve() : reject(new Error(`Clear failed: HTTP ${res.statusCode}`))));
    });
    req.on('error', reject);
    req.end();
  });
}

export function decodeValue(v) {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('doubleValue' in v) return v.doubleValue;
  if ('timestampValue' in v) return { __ts: v.timestampValue };
  if ('arrayValue' in v) return (v.arrayValue.values ?? []).map(decodeValue);
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields ?? {}).map(([k, x]) => [k, decodeValue(x)]));
  return undefined;
}

/**
 * Lists every document of one collection (owner read). Keyset pagination with runQuery ordered by
 * document name (the list endpoint's page tokens get slow on large emulator collections).
 */
export async function listDocs(fsHost, projectId, collPath, pageSize = 2000) {
  assertDemoTarget(projectId, fsHost);
  const segs = collPath.split('/');
  const collectionId = segs.pop();
  const parent = `${base(fsHost, projectId)}${segs.length ? `/${segs.join('/')}` : ''}`;
  const out = [];
  let after = null;
  for (;;) {
    const structuredQuery = {
      from: [{ collectionId }],
      orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
      limit: pageSize,
      ...(after ? { startAt: { values: [{ referenceValue: after }], before: false } } : {}),
    };
    const res = await fetch(`${parent}:runQuery`, { method: 'POST', headers: owner, body: JSON.stringify({ structuredQuery }) });
    if (!res.ok) throw new Error(`Query ${collPath} failed: ${await res.text()}`);
    const rows = (await res.json()).filter((r) => r.document);
    for (const r of rows) out.push({ id: r.document.name.split('/').pop(), data: decodeValue({ mapValue: { fields: r.document.fields ?? {} } }) });
    if (rows.length < pageSize) return out;
    after = rows.at(-1).document.name;
  }
}
