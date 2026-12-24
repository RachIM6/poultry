import "fake-indexeddb/auto";
import { Dexie } from "dexie";
import { describe, expect, it } from "vitest";
import { applyRecords, localDb, recordsOf, scopeKey, type LocalRecord } from "./db";

// Entities inside and outside the asked ones, some sorting between them ("movement", "notification"); a few records
// without a batch (a farm, a sale of eggs), and batches with no record.
const entities = ["batch", "dailyEntry", "movement", "notification", "weighing", "farm", "sale", "eggCollection"];
const mixed = Array.from({ length: 400 }, (_, i) => ({
  entity: entities[(i * 7) % entities.length],
  id: `r${(i * 37) % 1000}`,
  data: i % 9 === 0 ? { n: i } : { batchId: `b${i % 5}`, n: i },
}));
const asked = ["weighing", "farm", "batch", "dailyEntry", "eggCollection", "sale", "farm", "stockItem"]; // unsorted, a duplicate, one with no record
const anyOf = (db: ReturnType<typeof localDb>) => db.records.where("entity").anyOf(asked).toArray();

describe("recordsOf", () => {
  it("returns what anyOf returned: the same records, in the same order", async () => {
    const db = localDb({ userId: "records-of", organizationId: "org" });
    await applyRecords(db, mixed);
    const before = await anyOf(db);
    expect(before.length).toBeGreaterThan(200);
    expect(await recordsOf(db, asked)).toEqual(before);
  });

  it("with batches, returns their records only, each batch's in the same order as before", async () => {
    const db = localDb({ userId: "records-of-batches", organizationId: "org" });
    await applyRecords(db, mixed);
    const batches = ["b3", "b1", "b9", "b1"]; // b9 has nothing
    const before = (await anyOf(db)).filter((r) => batches.includes((r.data as { batchId?: string }).batchId ?? ""));
    const byBatch = (rs: LocalRecord[]) => ["b1", "b3"].map((b) => rs.filter((r) => (r.data as { batchId?: string }).batchId === b));
    const narrowed = await recordsOf(db, asked, batches);
    expect(narrowed).toHaveLength(before.length);
    expect(byBatch(narrowed)).toEqual(byBatch(before));
  });

  it("opens a phone's version-1 database with every record kept, and reads it by batch", async () => {
    const scope = { userId: "upgraded", organizationId: "org" };
    const v1 = new Dexie(`poultry-${scopeKey(scope)}`);
    v1.version(1).stores({ outbox: "id", needsAttention: "id", records: "key, entity", meta: "key" });
    await v1.table("records").bulkPut(mixed.map((r) => ({ key: `${r.entity}:${r.id}`, ...r })));
    await v1.table("outbox").put({ id: "o1", type: "flock.recordDay", payload: {}, createdAt: "2026-12-01T00:00:00Z" });
    v1.close();

    const db = localDb(scope);
    expect(await db.records.count()).toBe(mixed.length);
    expect(await db.outbox.count()).toBe(1);
    expect((await recordsOf(db, ["dailyEntry"], ["b2"])).map((r) => r.key)).toEqual(
      mixed.filter((r) => r.entity === "dailyEntry" && r.data.batchId === "b2").map((r) => `${r.entity}:${r.id}`).sort(),
    );
  });
});
