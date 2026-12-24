#!/usr/bin/env node
/**
 * Gatchapom v1 — Appwrite preservation export (Phase 0 "Preserve").
 *
 * Read-only. Every request this script makes is a GET; the request helper
 * refuses any other method, so no code path can write to Appwrite.
 *
 * Writes ./export/ (git-ignored) containing:
 *   project.json                      project + service inventory
 *   users/users.json                  all users, raw, incl. prefs + password hashes
 *   users/identities.json             OAuth identities (best effort)
 *   databases/<db>/database.json      database object
 *   databases/<db>/collections/<c>.json   collection schema (attributes, indexes, permissions)
 *   databases/<db>/documents/<c>.json     all documents in that collection
 *   storage/buckets.json              bucket objects
 *   storage/<bucket>/files.json       file metadata
 *   storage/<bucket>/files/<id><ext>  file bytes, named by $id to avoid name collisions
 *   functions/<fn>/function.json      function object (incl. vars, scopes, runtime)
 *   functions/<fn>/deployments.json   deployment list
 *   functions/<fn>/deployments/<id>-source.tar.gz   deployment source archive
 *   manifest.json                     sha256 + size of every file above, plus counts
 *
 * Environment:
 *   APPWRITE_API_KEY     required. Tick every *read* scope under Auth, Databases,
 *                        Storage and Functions when creating the key. The database
 *                        here is type "legacy" and Appwrite has renamed its scopes
 *                        more than once, so granting all read scopes in those four
 *                        categories is the reliable way to cover it.
 *   APPWRITE_PROJECT_ID  optional, defaults to the Gatchapom project.
 *   APPWRITE_ENDPOINT    optional, defaults to the fra region endpoint.
 *
 * Usage: node scripts/export-appwrite.mjs [--force]
 *   --force  clear a non-empty export/ first. Without it the script refuses to
 *            run into an existing export, which would inflate the disk counts.
 *
 * The key is never printed: it is sent only as a request header, and any error
 * text is scrubbed before it is logged.
 *
 * Exit code 0 only when every expected count matches and every byte verified.
 */

import { createHash } from 'node:crypto';
import { mkdir, writeFile, readdir, stat, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------- config ---

const PROJECT_ID = process.env.APPWRITE_PROJECT_ID || '67b0dc12003d03fa0a39';
const ENDPOINT = (process.env.APPWRITE_ENDPOINT || 'https://fra.cloud.appwrite.io/v1').replace(/\/+$/, '');
const API_KEY = process.env.APPWRITE_API_KEY;

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(REPO_ROOT, 'export');

/** Counts the export must reproduce, from the Appwrite Console on 2026-12-24. */
const EXPECTED = {
  users: 50,
  buckets: { stickers: 114, audio: 10, pfps: 5 },
  collections: { sticker_metadata: 114, messages: 10, timer_settings: 0 },
  functions: 1,
};

const PAGE = 100; // well inside every Appwrite limit; the whole project is small

// ------------------------------------------------------------- utilities ---

/** Strip the API key from any string before it reaches a log or a file. */
function scrub(text) {
  const s = String(text ?? '');
  return API_KEY ? s.split(API_KEY).join('<APPWRITE_API_KEY>') : s;
}

function log(...parts) {
  console.log(scrub(parts.join(' ')));
}

class HttpError extends Error {
  constructor(pathname, status, body) {
    // Deliberately records method, path and status only — never headers.
    super(`GET ${pathname} -> ${status}${body ? ` ${scrub(body).slice(0, 200)}` : ''}`);
    this.name = 'HttpError';
    this.status = status;
    this.pathname = pathname;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The only way this script talks to Appwrite. GET only, by construction.
 * @param {string} pathname  e.g. '/users'
 * @param {object} [opts]    { query, raw }
 */
async function get(pathname, { query, raw = false } = {}) {
  const url = new URL(ENDPOINT + pathname);
  for (const [k, v] of Object.entries(query || {})) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) v.forEach((item) => url.searchParams.append(`${k}[]`, item));
    else url.searchParams.append(k, String(v));
  }

  let lastErr;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    let res;
    try {
      res = await fetch(url, {
        method: 'GET', // hard-coded: this script never writes
        headers: {
          'X-Appwrite-Project': PROJECT_ID,
          'X-Appwrite-Key': API_KEY,
          Accept: raw ? '*/*' : 'application/json',
        },
      });
    } catch (cause) {
      lastErr = new Error(`GET ${pathname} -> network error: ${scrub(cause.message)}`);
      await sleep(500 * 2 ** attempt);
      continue;
    }

    if (res.status === 429 || res.status >= 500) {
      lastErr = new HttpError(pathname, res.status, await res.text().catch(() => ''));
      await sleep(1000 * 2 ** attempt);
      continue;
    }
    if (!res.ok) throw new HttpError(pathname, res.status, await res.text().catch(() => ''));

    return raw ? Buffer.from(await res.arrayBuffer()) : res.json();
  }
  throw lastErr;
}

/**
 * Walk a paginated list endpoint to completion with cursorAfter, then assert
 * that the number of items fetched equals the `total` the API reported.
 */
async function listAll(pathname, key, extraQueries = []) {
  const items = [];
  let cursor = null;
  let total = null;

  for (;;) {
    const queries = [
      ...extraQueries,
      JSON.stringify({ method: 'limit', values: [PAGE] }),
      ...(cursor ? [JSON.stringify({ method: 'cursorAfter', values: [cursor] })] : []),
    ];
    const page = await get(pathname, { query: { queries } });
    if (total === null) total = page.total;
    const batch = page[key] || [];
    items.push(...batch);
    if (batch.length < PAGE) break;
    cursor = batch[batch.length - 1].$id;
  }

  if (typeof total === 'number' && items.length !== total) {
    throw new Error(`GET ${pathname} -> fetched ${items.length} ${key} but API reported total ${total}`);
  }
  return { items, total };
}

async function writeJson(relPath, data) {
  const abs = path.join(OUT_DIR, relPath);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, JSON.stringify(data, null, 2) + '\n', 'utf8');
  return abs;
}

async function writeBytes(relPath, buf) {
  const abs = path.join(OUT_DIR, relPath);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, buf);
  return abs;
}

/** Keep only characters that are safe in a filename on every platform. */
function safeExt(name) {
  const ext = path.extname(String(name || ''));
  return /^\.[A-Za-z0-9]{1,10}$/.test(ext) ? ext.toLowerCase() : '';
}

async function walk(dir, base = dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(abs, base)));
    else if (entry.isFile()) out.push(path.relative(base, abs).split(path.sep).join('/'));
  }
  return out;
}

async function sha256File(abs) {
  const h = createHash('sha256');
  h.update(await readFile(abs));
  return h.digest('hex');
}

// ------------------------------------------------------------------ main ---

async function main() {
  if (!API_KEY) {
    console.error(
      'APPWRITE_API_KEY is not set.\n' +
        'Create a read-only API key in the Appwrite Console (Overview -> Integrations -> API keys),\n' +
        'ticking every read scope under Auth, Databases, Storage and Functions,\n' +
        'then set APPWRITE_API_KEY and re-run.'
    );
    process.exit(2);
  }

  log(`endpoint ${ENDPOINT}`);
  log(`project  ${PROJECT_ID}`);
  log(`output   ${OUT_DIR}`);

  // A leftover export/ would inflate the on-disk counts the manifest attests to,
  // so it has to go — but only after the key has been proven to work. Clearing it
  // first would let a rerun with a dead key destroy the only copy of the data.
  const force = process.argv.includes('--force');
  const existing = await readdir(OUT_DIR).catch(() => []);
  if (existing.length > 0 && !force) {
    console.error(
      `export/ already contains ${existing.length} entries. Re-run with --force to move it aside ` +
        'to export.prev-<timestamp>/, or move it yourself. Refusing to merge into a previous export.'
    );
    process.exit(2);
  }

  // Preflight: name the first endpoint that rejects the key, so a missing
  // scope costs one round trip instead of a half-finished export.
  const preflight = [
    ['users.read', '/users'],
    ['databases.read', '/databases'],
    ['buckets.read', '/storage/buckets'],
    ['functions.read', '/functions'],
  ];
  for (const [scope, p] of preflight) {
    try {
      await get(p, { query: { queries: [JSON.stringify({ method: 'limit', values: [1] })] } });
    } catch (err) {
      if (err instanceof HttpError && (err.status === 401 || err.status === 403)) {
        console.error(`API key rejected at ${p} (${err.status}). The key is missing the "${scope}" scope.`);
        process.exit(2);
      }
      throw err;
    }
  }

  // Appwrite serves the same records under two naming generations. This project's
  // database is type "legacy": the /databases ... /collections route needs the
  // deprecated collections.read scope, which the Console no longer offers, while
  // /tablesdb ... /tables serves the identical records under tables.read. Decide
  // which flavour this key can actually use before writing anything, rather than
  // discovering it halfway through.
  const probeDb = (await get('/databases', { query: { queries: [JSON.stringify({ method: 'limit', values: [1] })] } }))
    .databases?.[0];
  let dbApi = null;
  if (probeDb) {
    const flavours = [
      { name: 'tablesdb', collectionsPath: (d) => `/tablesdb/${d}/tables`, collectionsKey: 'tables',
        rowsPath: (d, c) => `/tablesdb/${d}/tables/${c}/rows`, rowsKey: 'rows', scope: 'tables.read + rows.read' },
      { name: 'databases', collectionsPath: (d) => `/databases/${d}/collections`, collectionsKey: 'collections',
        rowsPath: (d, c) => `/databases/${d}/collections/${c}/documents`, rowsKey: 'documents',
        scope: 'collections.read + documents.read' },
    ];
    for (const f of flavours) {
      try {
        await get(f.collectionsPath(probeDb.$id), {
          query: { queries: [JSON.stringify({ method: 'limit', values: [1] })] },
        });
        dbApi = f;
        break;
      } catch (err) {
        if (err instanceof HttpError && [401, 403, 404].includes(err.status)) continue;
        throw err;
      }
    }
    if (!dbApi) {
      console.error(
        'API key cannot read this project\'s collections under either naming generation.\n' +
          'Grant tables.read and rows.read (current names), or collections.read and documents.read (deprecated).'
      );
      process.exit(2);
    }
  }
  log(
    `preflight ok: users, databases, storage, functions` +
      (dbApi ? `; collections via the ${dbApi.name} API (${dbApi.scope})` : '')
  );

  // Only now that the key is known good is it safe to displace a previous export,
  // and it is renamed rather than deleted so the old copy always survives.
  if (existing.length > 0) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const aside = path.join(REPO_ROOT, `export.prev-${stamp}`);
    await rename(OUT_DIR, aside);
    log(`--force: previous export moved aside to ${path.basename(aside)}/`);
  }
  await mkdir(OUT_DIR, { recursive: true });

  const warnings = [];
  // Integrity failures, as opposed to warnings: these make the export untrustworthy
  // and are merged into the manifest's `mismatches`, so the script exits nonzero.
  const integrityFailures = [];
  const counts = { users: 0, buckets: {}, collections: {}, functions: 0 };
  const signatureChecks = [];

  // ---- users (with prefs, password hashes and messaging targets) ----------
  const users = await listAll('/users', 'users');
  counts.users = users.items.length;
  await writeJson('users/users.json', users.items);
  const noHash = users.items.filter((u) => !u.password).map((u) => u.$id);
  if (noHash.length) {
    warnings.push({
      kind: 'users_without_password_hash',
      detail: 'OAuth-only or anonymous accounts carry no password hash; this is expected, not a failure.',
      count: noHash.length,
      userIds: noHash,
    });
  }
  const withPrefs = users.items.filter((u) => u.prefs && Object.keys(u.prefs).length > 0).length;
  log(`users: ${counts.users} (${withPrefs} with prefs, ${counts.users - noHash.length} with password hashes)`);

  try {
    const identities = await listAll('/users/identities', 'identities');
    await writeJson('users/identities.json', identities.items);
    log(`identities: ${identities.items.length}`);
  } catch (err) {
    warnings.push({ kind: 'identities_unavailable', detail: scrub(err.message) });
    log(`identities: skipped (${scrub(err.message)})`);
  }

  // ---- databases, collection schemas and documents ------------------------
  const databases = await listAll('/databases', 'databases');
  for (const db of databases.items) {
    await writeJson(`databases/${db.$id}/database.json`, db);
    const collections = await listAll(dbApi.collectionsPath(db.$id), dbApi.collectionsKey);
    for (const col of collections.items) {
      await writeJson(`databases/${db.$id}/collections/${col.$id}.json`, col);
      const docs = await listAll(dbApi.rowsPath(db.$id, col.$id), dbApi.rowsKey);
      await writeJson(`databases/${db.$id}/documents/${col.$id}.json`, docs.items);
      counts.collections[col.$id] = docs.items.length;
      log(`collection ${db.$id}/${col.$id}: ${docs.items.length} documents`);
    }
  }

  // ---- storage buckets and every file's bytes -----------------------------
  const buckets = await listAll('/storage/buckets', 'buckets');
  await writeJson('storage/buckets.json', buckets.items);
  for (const bucket of buckets.items) {
    const files = await listAll(`/storage/buckets/${bucket.$id}/files`, 'files');
    await writeJson(`storage/${bucket.$id}/files.json`, files.items);
    counts.buckets[bucket.$id] = files.items.length;

    let downloaded = 0;
    for (const file of files.items) {
      // /download returns the stored bytes; /view and /preview may transform them.
      const buf = await get(`/storage/buckets/${bucket.$id}/files/${file.$id}/download`, { raw: true });
      const rel = `storage/${bucket.$id}/files/${file.$id}${safeExt(file.name)}`;
      await writeBytes(rel, buf);
      downloaded += 1;

      // A truncated download is still a file on disk, so byte-level checks are
      // integrity failures, not warnings.
      if (typeof file.sizeOriginal === 'number' && buf.length !== file.sizeOriginal) {
        integrityFailures.push({
          item: `file:${bucket.$id}/${file.$id}`,
          kind: 'file_size_mismatch',
          path: rel,
          name: file.name,
          expected: file.sizeOriginal,
          actual: buf.length,
        });
      }
      // Appwrite records an md5 in `signature`. For an encrypted or compressed
      // bucket that md5 can cover the stored bytes rather than the original, so a
      // disagreement is only evidence of corruption when it is not systematic.
      // Collect the comparisons here and judge them per bucket below.
      if (typeof file.signature === 'string' && /^[0-9a-f]{32}$/.test(file.signature)) {
        signatureChecks.push({
          bucketId: bucket.$id,
          encrypted: bucket.encryption === true,
          compressed: bucket.compression && bucket.compression !== 'none',
          item: `file:${bucket.$id}/${file.$id}`,
          path: rel,
          name: file.name,
          expected: file.signature,
          actual: createHash('md5').update(buf).digest('hex'),
        });
      }
    }
    log(`bucket ${bucket.$id} (${bucket.name}): ${downloaded} files downloaded`);
  }

  // Per bucket: isolated signature disagreement means corrupted bytes; a bucket
  // where every signature disagrees means the signature covers the stored form.
  for (const bucket of buckets.items) {
    const checks = signatureChecks.filter((c) => c.bucketId === bucket.$id);
    if (checks.length === 0) continue;
    const bad = checks.filter((c) => c.expected !== c.actual);
    if (bad.length === 0) {
      log(`bucket ${bucket.$id}: md5 verified against stored signature for all ${checks.length} files`);
    } else if (bad.length === checks.length && (checks[0].encrypted || checks[0].compressed)) {
      warnings.push({
        kind: 'signature_covers_stored_bytes',
        bucketId: bucket.$id,
        detail:
          'Every file in this bucket disagrees with its md5 signature, and the bucket is encrypted ' +
          'or compressed, so the signature covers the stored form rather than the original. ' +
          'Byte counts were verified against sizeOriginal instead.',
        files: checks.length,
      });
      log(`bucket ${bucket.$id}: signature covers stored bytes, size-verified instead (see manifest)`);
    } else {
      integrityFailures.push(...bad.map((c) => ({ ...c, kind: 'file_signature_mismatch' })));
    }
  }

  // ---- functions: definition plus deployment source ------------------------
  const functions = await listAll('/functions', 'functions');
  counts.functions = functions.items.length;
  const functionSourcePointers = [];
  const savedDeploymentSources = new Set();
  for (const fn of functions.items) {
    await writeJson(`functions/${fn.$id}/function.json`, fn);
    const deployments = await listAll(`/functions/${fn.$id}/deployments`, 'deployments');
    await writeJson(`functions/${fn.$id}/deployments.json`, deployments.items);

    if (deployments.items.length === 0) {
      warnings.push({ kind: 'function_without_deployment', functionId: fn.$id, name: fn.name });
    }
    for (const dep of deployments.items) {
      // A deployment built from a connected repo records its origin; keep that as
      // a provenance pointer whether or not the archive downloads.
      if (dep.providerRepositoryUrl || dep.providerCommitHash) {
        functionSourcePointers.push({
          functionId: fn.$id,
          deploymentId: dep.$id,
          type: dep.type,
          repository: dep.providerRepositoryUrl,
          branch: dep.providerBranch,
          commit: dep.providerCommitHash,
          commitUrl: dep.providerCommitUrl,
        });
      }

      const rel = `functions/${fn.$id}/deployments/${dep.$id}-source.tar.gz`;
      try {
        const buf = await get(`/functions/${fn.$id}/deployments/${dep.$id}/download`, {
          raw: true,
          query: { type: 'source' },
        });
        await writeBytes(rel, buf);
        savedDeploymentSources.add(`${fn.$id}/${dep.$id}`);
        if (typeof dep.sourceSize === 'number' && dep.sourceSize > 0 && buf.length !== dep.sourceSize) {
          integrityFailures.push({
            item: `deployment:${fn.$id}/${dep.$id}`,
            kind: 'deployment_source_size_mismatch',
            path: rel,
            expected: dep.sourceSize,
            actual: buf.length,
          });
        }
        log(`function ${fn.$id} deployment ${dep.$id}: ${buf.length} bytes of source`);
      } catch (err) {
        // The function's code is the point of this part of the export, so a
        // failed download of an active deployment is a failure, not a warning.
        const fatal = dep.activate === true || dep.status === 'ready' || fn.deploymentId === dep.$id;
        const record = {
          item: `deployment:${fn.$id}/${dep.$id}`,
          kind: 'deployment_source_unavailable',
          functionId: fn.$id,
          deploymentId: dep.$id,
          expected: 'source archive on disk',
          actual: 'download failed',
          detail: scrub(err.message),
        };
        if (fatal) integrityFailures.push(record);
        else warnings.push(record);
        log(`function ${fn.$id} deployment ${dep.$id}: source download failed (${scrub(err.message)})`);
      }
    }
  }

  // ---- project inventory ---------------------------------------------------
  await writeJson('project.json', {
    projectId: PROJECT_ID,
    endpoint: ENDPOINT,
    exportedAt: new Date().toISOString(),
    databases: databases.items.map((d) => ({ $id: d.$id, name: d.name, type: d.type })),
    buckets: buckets.items.map((b) => ({ $id: b.$id, name: b.name })),
    functions: functions.items.map((f) => ({ $id: f.$id, name: f.name, runtime: f.runtime })),
    userCount: counts.users,
  });

  // ---- manifest: checksums over what is actually on disk -------------------
  const relPaths = (await walk(OUT_DIR)).filter((p) => p !== 'manifest.json').sort();
  const files = [];
  let totalBytes = 0;
  for (const rel of relPaths) {
    const abs = path.join(OUT_DIR, rel);
    const st = await stat(abs);
    files.push({ path: rel, bytes: st.size, sha256: await sha256File(abs) });
    totalBytes += st.size;
  }

  // Counts are recomputed from the files on disk, not from the API's totals,
  // so the manifest attests to what was actually preserved.
  const onDisk = {
    users: JSON.parse(await readFile(path.join(OUT_DIR, 'users/users.json'), 'utf8')).length,
    buckets: {},
    collections: {},
    // Counted from the files written, not from the API list, so a function whose
    // definition failed to save cannot pass as preserved.
    functions: relPaths.filter((p) => /^functions\/[^/]+\/function\.json$/.test(p)).length,
    deploymentSources: relPaths.filter((p) => /^functions\/[^/]+\/deployments\/.+\.tar\.gz$/.test(p)).length,
  };
  for (const bucket of buckets.items) {
    onDisk.buckets[bucket.$id] = relPaths.filter((p) =>
      p.startsWith(`storage/${bucket.$id}/files/`)
    ).length;
  }
  for (const db of databases.items) {
    for (const rel of relPaths.filter((p) => p.startsWith(`databases/${db.$id}/documents/`))) {
      const colId = path.basename(rel, '.json');
      onDisk.collections[colId] = JSON.parse(await readFile(path.join(OUT_DIR, rel), 'utf8')).length;
    }
  }

  const mismatches = [];
  const compare = (label, expected, actual) => {
    if (expected !== actual) mismatches.push({ item: label, expected, actual });
  };
  compare('users', EXPECTED.users, onDisk.users);
  compare('functions', EXPECTED.functions, onDisk.functions);
  for (const [id, n] of Object.entries(EXPECTED.buckets)) compare(`bucket:${id}`, n, onDisk.buckets[id] ?? 0);
  for (const [id, n] of Object.entries(EXPECTED.collections)) {
    compare(`collection:${id}`, n, onDisk.collections[id] ?? 0);
  }
  for (const id of Object.keys(onDisk.buckets)) {
    if (!(id in EXPECTED.buckets)) mismatches.push({ item: `bucket:${id}`, expected: 'not expected', actual: onDisk.buckets[id] });
  }
  for (const id of Object.keys(onDisk.collections)) {
    if (!(id in EXPECTED.collections)) mismatches.push({ item: `collection:${id}`, expected: 'not expected', actual: onDisk.collections[id] });
  }
  // Byte-level and function-code failures count as mismatches too: the export is
  // only complete when the code is on disk and every file verified.
  mismatches.push(...integrityFailures);

  const manifest = {
    tool: 'scripts/export-appwrite.mjs',
    generatedAt: new Date().toISOString(),
    endpoint: ENDPOINT,
    projectId: PROJECT_ID,
    readOnly: true,
    checksumAlgorithm: 'sha256',
    databaseApi: dbApi ? dbApi.name : null,
    counts: onDisk,
    expected: EXPECTED,
    countsMatch: mismatches.length === 0,
    mismatches,
    warnings,
    functionSourcePointers,
    totals: { files: files.length, bytes: totalBytes },
    files,
  };
  await writeJson('manifest.json', manifest);

  log('');
  log(`manifest: ${files.length} files, ${totalBytes} bytes, sha256 recorded for each`);
  if (warnings.length) log(`warnings: ${warnings.length} (see manifest.json)`);

  if (mismatches.length) {
    console.error('INCOMPLETE — the export does not match the expected Console counts:');
    for (const m of mismatches) {
      console.error(`  ${m.item}${m.kind ? ` [${m.kind}]` : ''}: expected ${m.expected}, got ${m.actual}`);
    }
    process.exit(1);
  }
  log(
    `counts match the expected Console numbers ` +
      `(${onDisk.users} users, ${onDisk.functions} function with ${onDisk.deploymentSources} deployment source archive(s)). ` +
      `Phase 0 export complete.`
  );
}

main().catch((err) => {
  console.error(scrub(err && err.stack ? err.stack : String(err)));
  process.exit(1);
});
