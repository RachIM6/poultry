import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { v7 as uuidv7 } from "uuid";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { registry } from "@/app/api/sync/registry";
import { db } from "@/lib/db";
import { push } from "@/lib/sync/server";
import type { TenantContext } from "@/lib/tenant";
import { postPending } from "@/modules/finance";
import { AccountsFile } from "@/modules/finance/schema";
import { tenant } from "@/test/tenant";

// Every SQL statement Prisma sends goes through the pg driver its adapter loads: count the calls there.
const require = createRequire(import.meta.url);
const pg = createRequire(require.resolve("@prisma/adapter-pg"))("pg") as typeof import("pg");

const m = (type: string, payload: unknown) => ({ id: uuidv7(), type, payload, createdAt: "2026-03-01T08:00:00+01:00" });

describe("a posting backlog larger than a page (SPEC-finance FN7, §9 \"Postings catch up\")", () => {
  let ctx: TenantContext;
  const purchases: string[] = [];

  beforeAll(async () => {
    const { accounts } = AccountsFile.parse(JSON.parse(readFileSync("prisma/seed/finance/accounts.json", "utf8")));
    await db.ledgerAccount.createMany({ data: accounts.map((x) => ({ chart: x.chart, number: x.number, label: x.label, parentNumber: x.parent, fallback: x.fallback })) });
    ctx = await tenant("+212600000001");
    const farm = uuidv7(), supplier = uuidv7(), feed = uuidv7();
    for (let i = 0; i < 250; i++) purchases.push(uuidv7());
    const done = await push(
      ctx,
      [
        m("farm-registry.createFarm", { id: farm, name: "F", region: "R", province: "P", commune: "C", gps: null, onssa: null }),
        m("inventory.createSupplier", { id: supplier, name: "Alf", phone: null }),
        m("inventory.createStockItem", { id: feed, farmId: farm, productId: null, kind: "feed", name: "Démarrage", unit: "kg", lot: null, expiresOn: null }),
        // a first sync's backlog, more than a page: 250 feed purchases of 90,00 DH, 30,00 paid cash, none posted yet
        ...purchases.map((id) => m("inventory.recordPurchase", { id, movementId: uuidv7(), supplierId: supplier, stockItemId: feed, day: "2026-03-02", quantity: 20_000, unitPriceCentimes: "450", paidCentimes: "3000", dueOn: null })),
      ],
      registry,
    );
    expect(done.results.every((r) => r.status === "applied")).toBe(true);
  }, 120_000);

  it("posts the whole backlog in one run, page by page, every entry balanced", async () => {
    const spy = vi.spyOn(pg.Client.prototype, "query");
    let posted: number, queries: number;
    try {
      posted = await postPending(ctx);
    } finally {
      queries = spy.mock.calls.length;
      spy.mockRestore();
    }

    expect(posted).toBe(250);
    // the entity, locked months, default accounts and chart read once per page (~7.5 queries an entry, ~13 when per entry)
    expect(queries).toBeLessThan(250 * 9);
    const entries = await db.journalEntry.findMany({ where: { organizationId: ctx.organizationId }, include: { lines: true } });
    expect(entries).toHaveLength(250);
    expect(new Set(entries.map((e) => e.sourceId))).toEqual(new Set(purchases));
    for (const e of entries) {
      expect(e.lines.reduce((s, l) => s + l.debitCentimes, 0n)).toBe(e.lines.reduce((s, l) => s + l.creditCentimes, 0n));
    }
    expect(await postPending(ctx)).toBe(0); // nothing left pending
  }, 120_000);
});
