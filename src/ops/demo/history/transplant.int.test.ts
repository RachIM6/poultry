import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { addFarmDays, farmDayOf } from "@/lib/kernel/farm-day";
import { seedDemo } from "@/ops/demo";
import { createOrganization } from "@/modules/farm-registry";
import { addOwner } from "@/modules/identity";
import { tenant } from "@/test/tenant";
import { COMPANY_NAME } from "./company";
import { type Org, resetDemo } from "./reset";

// DEMO_EXPORT, DEMO_IMPORT and the reset under them, on a small organisation shaped like the seed's (the full history
// is demo.int.test.ts, half an hour): what an import refuses, what the reset locks and keeps, and a whole move.
const PHONE = "+212652793289";
const file = join(tmpdir(), `demo-transplant-${process.pid}.jsonl`);
const forgedFile = join(tmpdir(), `demo-transplant-forged-${process.pid}.jsonl`);
const otherFile = join(tmpdir(), `demo-transplant-other-${process.pid}.jsonl`);

const auditOf = async (organizationId: string) => (await db.auditEvent.findMany({ where: { organizationId }, select: { action: true } })).map((e) => e.action).sort();
const counts = () =>
  Promise.all([db.organization.count(), db.user.count(), db.membership.count(), db.farm.count(), db.auditEvent.count(), db.change.count(), db.syncVersion.findMany({ orderBy: { organizationId: "asc" } })]);
/** The export with its meta changed, as a hand-edited or stale file would be. */
const forged = (patch: object) => {
  const [head, ...rest] = readFileSync(file, "utf8").split("\n");
  writeFileSync(forgedFile, [`#meta\t${JSON.stringify({ ...JSON.parse(head.slice(6)), ...patch })}`, ...rest].join("\n"));
  return forgedFile;
};

describe("demo history moved to another database", () => {
  let ownerId: string;
  let farm: Org;
  let companyId: string;
  let customer: string; // another organisation of the same account, not the seed's (its other member looks made up)

  beforeAll(async () => {
    const owner = await tenant(PHONE, "LPRI");
    ownerId = owner.userId;
    farm = { id: owner.organizationId, name: "LPRI" };
    await db.farm.create({ data: { id: uuidv7(), organizationId: farm.id, name: "Ferme Démo Ben Ahmed", region: "Casablanca-Settat", province: "Settat", commune: "Ben Ahmed" } });
    await db.syncVersion.upsert({ where: { organizationId: farm.id }, create: { organizationId: farm.id, version: 7n }, update: {} });
    const { version } = await db.syncVersion.findUniqueOrThrow({ where: { organizationId: farm.id } });
    await db.change.create({ data: { organizationId: farm.id, version: version + 1n, entity: "farm", entityId: uuidv7(), data: { name: "a record" } } });
    await db.syncVersion.update({ where: { organizationId: farm.id }, data: { version: version + 1n } });
    // The seed's company, made by its associate (a made-up user) and co-owned by the account.
    const associate = await db.user.create({ data: { phoneNumber: "+212600000098", name: "Driss Bennani", email: "212600000098@phone.invalid" } });
    const company = await createOrganization(associate.id, { name: COMPANY_NAME, form: "company", locale: "fr" });
    if (!company.ok) throw new Error(company.error);
    companyId = company.value.organizationId;
    await db.$transaction((tx) => addOwner(tx, { organizationId: companyId, userId: ownerId, locale: "fr" }));
    customer = (await tenant("+212600000097", "Ferme Ouled Ali")).organizationId;
    await db.$transaction((tx) => addOwner(tx, { organizationId: customer, userId: ownerId, locale: "fr" }));
    await db.farm.create({ data: { id: uuidv7(), organizationId: customer, name: "Ferme Ouled Ali", region: "Souss-Massa", province: "Agadir", commune: "Drarga" } });

    // The copy after the history (reset, then told today), written to the file; here, as on the hosted database, it isn't told yet.
    const syncBefore = String((await db.syncVersion.findUniqueOrThrow({ where: { organizationId: farm.id } })).version);
    const event = (action: string, after: object) => ({ organizationId: farm.id, entity: "Organization", entityId: farm.id, action, after });
    await db.auditEvent.createMany({ data: [event("export", { rows: 1 }), event("demo-reset", { syncBefore }), event("demo-history", { key: { from: "2025-09-01", version: 1 }, today: farmDayOf(new Date()) })] });
    expect((await seedDemo({ phone: PHONE, exportTo: file })).lines[0]).toMatch(/rows of « LPRI »/);
    await db.auditEvent.deleteMany({ where: { organizationId: farm.id, action: "demo-history" } });
  }, 60_000);
  afterAll(() => {
    for (const f of [file, forgedFile, otherFile]) rmSync(f, { force: true });
  });

  it("refuses an import whose organisation changed since the copy (its sync counter), nothing changed", async () => {
    const before = await counts();
    await expect(seedDemo({ phone: PHONE, importFrom: forged({ syncBefore: "1" }) })).rejects.toThrow(/changed since the backup/);
    expect(await counts()).toEqual(before);
  });

  it("refuses an import on another day than the history was told, nothing changed", async () => {
    const before = await counts();
    await expect(seedDemo({ phone: PHONE, importFrom: forged({ today: addFarmDays(farmDayOf(new Date()), -1) }) })).rejects.toThrow(/not today/);
    expect(await counts()).toEqual(before);
  });

  it("refuses an import whose organisation changes between the check and the transaction, nothing changed", async () => {
    const before = await counts();
    const transaction = db.$transaction.bind(db);
    const spy = vi.spyOn(db, "$transaction").mockImplementationOnce((async (...args: Parameters<typeof transaction>) => {
      await db.syncVersion.update({ where: { organizationId: farm.id }, data: { version: { increment: 1 } } }); // a phone syncs just then
      return transaction(...args);
    }) as never);
    try {
      await expect(seedDemo({ phone: PHONE, importFrom: file })).rejects.toThrow(/changed since the backup/);
    } finally {
      spy.mockRestore();
      await db.syncVersion.update({ where: { organizationId: farm.id }, data: { version: { decrement: 1 } } });
    }
    expect(await counts()).toEqual(before);
  });

  it("fails within seconds while the journal is being written, instead of making every writer wait", { timeout: 60_000 }, async () => {
    const before = await counts();
    let release!: () => void;
    let locked!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const isLocked = new Promise<void>((r) => (locked = r));
    const writer = db.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(`LOCK TABLE "JournalEntry" IN ROW EXCLUSIVE MODE`); // what any posting takes
        locked();
        await held;
      },
      { timeout: 60_000 },
    );
    await isLocked;
    try {
      const started = Date.now();
      const outcome = await Promise.race([
        resetDemo(ownerId, farm, []).then(() => "reset", (e: Error) => e.message),
        new Promise((r) => setTimeout(() => r("still waiting"), 20_000)),
      ]);
      expect(outcome).toMatch(/55P03/); // lock_not_available
      expect(Date.now() - started).toBeLessThan(15_000);
    } finally {
      release();
      await writer;
    }
    expect(await counts()).toEqual(before);
  });

  it("refuses a reset or an export while a table is not classified", async () => {
    const before = await counts();
    await db.$executeRawUnsafe(`CREATE TABLE "Unclassified" (id int)`);
    try {
      await expect(resetDemo(ownerId, farm, [])).rejects.toThrow(/table Unclassified is not classified/);
      await expect(seedDemo({ phone: PHONE, exportTo: otherFile })).rejects.toThrow(/table Unclassified is not classified/);
    } finally {
      await db.$executeRawUnsafe(`DROP TABLE "Unclassified"`);
    }
    expect(await counts()).toEqual(before);
  });

  it("moves the history: the copy's rows back, the operator's events kept, the import audited, the ledger write-once again", { timeout: 120_000 }, async () => {
    const rows = async () => ({
      farms: await db.farm.findMany({ where: { organizationId: { in: [farm.id, companyId] } }, orderBy: { id: "asc" } }),
      company: await db.organization.findUnique({ where: { id: companyId } }),
      members: await db.membership.findMany({ where: { organizationId: { in: [farm.id, companyId] } }, orderBy: { id: "asc" } }),
      changes: await db.change.findMany({ where: { organizationId: { in: [farm.id, companyId] } }, orderBy: [{ organizationId: "asc" }, { version: "asc" }] }),
      sync: await db.syncVersion.findMany({ where: { organizationId: { in: [farm.id, companyId] } }, orderBy: { organizationId: "asc" } }),
    });
    const before = await rows();
    const audit = await auditOf(farm.id); // the hosted organisation's own events, the operator's among them
    expect(audit).toEqual(expect.arrayContaining(["demo-reset", "export"]));
    // A forged file can't widen what the reset may wipe: the seed's names are the code's, not the file's.
    const result = await seedDemo({ phone: PHONE, importFrom: forged({ companyNames: [COMPANY_NAME, "Ferme Ouled Ali"], farmNames: ["Ferme Démo Ben Ahmed", "Ferme Ouled Ali"] }) });
    expect(result.added).toBe(true);
    expect(await rows()).toEqual(before);
    expect(await db.farm.count({ where: { organizationId: customer } })).toBe(1);
    // The operator's events kept; the copy's own events moved (the marker among them, its operator's not); this reset's and this import's.
    expect(await auditOf(farm.id)).toEqual([...audit, "demo-history", "demo-import", "demo-reset"].sort());
    const triggers = await db.$queryRaw<{ tgname: string; tgenabled: string }[]>`
      SELECT tgname::text AS tgname, tgenabled::text AS tgenabled FROM pg_trigger WHERE tgname IN ('JournalEntry_immutable', 'JournalLine_immutable', 'PostingOverride_append_only') ORDER BY tgname`;
    expect(triggers).toEqual(["JournalEntry_immutable", "JournalLine_immutable", "PostingOverride_append_only"].map((tgname) => ({ tgname, tgenabled: "O" })));
    expect(await seedDemo({ phone: PHONE, importFrom: file })).toEqual({ added: false, lines: [expect.stringMatching(/nothing added/)] });
  });
});
