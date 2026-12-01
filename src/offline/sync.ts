import { MAX_MUTATIONS_PER_PUSH, MAX_PULL_RECORDS, SCOPE_HEADER, type PullResponse, type PushResponse } from "@/lib/sync/protocol";
import type { ReferenceData } from "@/modules/reference-data/schema";
import { applyRecords, cachedReference, localDb, metaValue, scopeKey, storeReference, type LocalDb, type Scope, type SyncOutcome } from "./db";

type Fetch = typeof fetch;
const BACKGROUND_SYNC_TAG = "poultry-outbox";
const INTERVAL_MS = 60_000; // ADR-003 §6

/**
 * One round: push the outbox in order, then pull until up to date. Safe to call anytime; the outcome is stored in
 * `meta` so every screen shows it. Never drops a queued mutation: only `applied` or `rejected` results remove one.
 * `outboxOnly`: Background Sync's round, which has nothing to do once the outbox is empty. Reference data (R4) is asked
 * for when the pull moved the cursor, or with `reference` (a page's first round), not on every 60 s round.
 */
export function syncOnce(db: LocalDb, scope: Scope, fetchFn: Fetch = fetch, { outboxOnly = false, reference = false } = {}): Promise<SyncOutcome> {
  return exclusive(scope, async () => {
    if (outboxOnly && (await db.outbox.count()) === 0) return "ok";
    const cursor = await metaValue(db, "cursor");
    let outcome: SyncOutcome;
    try {
      outcome = await pushOutbox(db, scope, fetchFn);
      if (outcome === "ok") outcome = await pullChanges(db, scope, fetchFn);
    } catch {
      outcome = "offline"; // fetch failed: no network
    }
    await db.meta.put({ key: "lastOutcome", value: outcome });
    if (outcome === "ok") {
      await db.meta.put({ key: "lastSyncAt", value: new Date().toISOString() });
      if (reference || (await metaValue(db, "cursor")) !== cursor) await refreshReference(fetchFn).catch(() => {}); // the cached copy stays usable
    }
    return outcome;
  });
}

// One round at a time per database, across tabs and the service worker: two at once would both push the same queued
// writes. The second waits, then finds them sent. Web Locks: Chrome 69, Safari 15.4, Firefox 96; without, as before.
function exclusive<T>(scope: Scope, round: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  return locks ? locks.request(`poultry-sync:${scopeKey(scope)}`, round) : round();
}

/** R4: reference data, downloaded again only when the server's copy changed (ETag). */
export async function refreshReference(fetchFn: Fetch = fetch) {
  const cached = await cachedReference();
  const res = await fetchFn("/api/reference", { headers: cached ? { "if-none-match": cached.etag } : {} });
  if (res.status !== 200) return; // 304: unchanged
  await storeReference(res.headers.get("etag") ?? "", (await res.json()) as ReferenceData);
}

// The scope header lets the server refuse a push or pull made with another user's session (409).
const headers = (scope: Scope) => ({ "x-requested-with": "poultry", [SCOPE_HEADER]: scopeKey(scope) });

function failure(status: number): SyncOutcome | undefined {
  if (status === 401) return "unauthenticated";
  if (status === 409) return "wrong-scope";
  if (status !== 200) return "offline"; // 429, 5xx: try again later
}

async function pushOutbox(db: LocalDb, scope: Scope, fetchFn: Fetch): Promise<SyncOutcome> {
  for (;;) {
    const batch = await db.outbox.orderBy("id").limit(MAX_MUTATIONS_PER_PUSH).toArray();
    if (batch.length === 0) return "ok";
    const res = await fetchFn("/api/sync/push", {
      method: "POST",
      headers: { ...headers(scope), "content-type": "application/json" },
      body: JSON.stringify({ mutations: batch.map(({ id, type, payload, createdAt }) => ({ id, type, payload, createdAt })) }),
    });
    const failed = failure(res.status);
    if (failed) return failed;
    const { results } = (await res.json()) as PushResponse;

    await db.transaction("rw", db.outbox, db.needsAttention, db.records, db.meta, async () => {
      for (const result of results) {
        const entry = batch.find((e) => e.id === result.id);
        if (!entry) continue;
        await db.outbox.delete(entry.id);
        if (result.status === "rejected") {
          await db.needsAttention.put({ ...entry, messageKey: result.messageKey, ...(result.messageValues && { messageValues: result.messageValues }) }); // ADR-003 §7: never dropped silently
          // The local copy showed a write the server refused: drop it and read those records back (ADR-014). The
          // cursor stays: a change the pull skipped while the write was queued comes back with them.
          const keys = entry.recordKeys ?? [];
          for (const key of keys) await db.records.delete(key);
          await db.meta.put({ key: "refetch", value: [...new Set([...((await metaValue(db, "refetch")) ?? []), ...keys])] });
        }
      }
    });
    if (results.length < batch.length) return "offline"; // the server stopped on an error: the rest waits
  }
}

async function pullChanges(db: LocalDb, scope: Scope, fetchFn: Fetch): Promise<SyncOutcome> {
  // ADR-014: first the refused writes' records, whatever the cursor; the cursor doesn't move for them.
  for (;;) {
    const keys = ((await metaValue(db, "refetch")) ?? []).slice(0, MAX_PULL_RECORDS);
    if (keys.length === 0) break;
    const res = await fetchFn(`/api/sync/pull?records=${encodeURIComponent(keys.join(","))}`, { headers: headers(scope) });
    const unreadable = res.status === 400; // a key the server refuses: read everything again instead (ADR-003's reset)
    const failed = unreadable ? undefined : failure(res.status);
    if (failed) return failed;
    const changes = unreadable ? [] : ((await res.json()) as PullResponse).changes.filter((c) => keys.includes(`${c.entity}:${c.id}`));
    await merge(db, changes, async () => {
      if (unreadable) await db.meta.put({ key: "cursor", value: 0 });
      await db.meta.put({ key: "refetch", value: ((await metaValue(db, "refetch")) ?? []).filter((k) => !keys.includes(k)) });
    });
  }
  for (;;) {
    const since = (await metaValue(db, "cursor")) ?? 0;
    // From 0, a snapshot without deleted records (ADR-014): merge replaces the phone's copy with it.
    const res = await fetchFn(`/api/sync/pull?since=${since}${since === 0 ? "&snapshot=1" : ""}`, { headers: headers(scope) });
    const failed = failure(res.status);
    if (failed) return failed;
    const page = (await res.json()) as PullResponse;
    await merge(db, page.changes, () => db.meta.put({ key: "cursor", value: page.version }), since === 0);
    if (!page.hasMore) return "ok";
  }
}

/**
 * Applies pulled changes, then `done` (the cursor), in one transaction. A snapshot (ADR-014) has no deleted records,
 * so it replaces the phone's copy instead of adding to it.
 */
function merge(db: LocalDb, changes: PullResponse["changes"], done: () => Promise<unknown>, snapshot = false) {
  return db.transaction("rw", db.records, db.outbox, db.meta, async () => {
    // A record with a write still queued keeps its local value; the server's change for that write comes later.
    const pending = new Set((await db.outbox.toArray()).flatMap((e) => e.recordKeys ?? []));
    if (snapshot) await db.records.filter((r) => !pending.has(r.key)).delete();
    await applyRecords(db, changes.filter((change) => !pending.has(`${change.entity}:${change.id}`)));
    await done();
  });
}

// One loop per signed-in scope on this page, however many components ask for it.
const engines = new Map<string, { run: () => Promise<void>; users: number; stop: () => void }>();

/** ADR-003 §6: sync now, when the network returns, when the app comes back to the front, and every 60 s while in front. */
export function startSync(scope: Scope): () => void {
  const key = scopeKey(scope);
  let engine = engines.get(key);
  if (!engine) {
    const db = localDb(scope);
    let running: Promise<void> | undefined;
    let again = false;
    let opened = true; // until a round succeeds: the page's first one also asks for reference data
    // A request during a round (a write, a server-side change) gets one more round after it: the current one may have
    // pushed or pulled before that change existed.
    const run = (): Promise<void> => {
      if (running) {
        again = true;
        return running;
      }
      running = syncOnce(db, scope, fetch, { reference: opened })
        .then((outcome) => {
          if (outcome === "ok") opened = false;
        })
        .finally(() => {
          running = undefined;
          if (again) {
            again = false;
            void run();
          }
        });
      return running;
    };
    const onVisible = () => document.visibilityState === "visible" && void run();
    window.addEventListener("online", run);
    document.addEventListener("visibilitychange", onVisible); // iPhone has no Background Sync
    const timer = setInterval(onVisible, INTERVAL_MS); // not while hidden: becoming visible syncs at once
    const stop = () => {
      window.removeEventListener("online", run);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(timer);
      engines.delete(key);
    };
    engine = { run, users: 0, stop };
    engines.set(key, engine);
  }
  engine.users++;
  void engine.run();
  const e = engine;
  return () => {
    if (--e.users === 0) e.stop();
  };
}

/**
 * After a local write: sync now if the page has a loop, and let Android finish it later if the page closes. The rounds
 * take turns (syncOnce's lock): the worker's, usually second, stands down when it finds the outbox already sent.
 */
export function requestSync() {
  for (const engine of engines.values()) void engine.run();
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  void navigator.serviceWorker.ready
    .then((reg) => (reg as ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } }).sync?.register(BACKGROUND_SYNC_TAG))
    .catch(() => {}); // not supported (iPhone, Firefox): the loop above covers it
}

export { BACKGROUND_SYNC_TAG };
