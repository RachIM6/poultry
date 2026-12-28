import { describe, expect, it } from "vitest";
import { checkDisposal, checkManure, DISPOSAL_METHODS, disposalGaps } from "./disposal";

// SPEC-m2-compliance BS6, BS7, CQ4, §8 fixture.
describe("dead-bird disposal", () => {
  it("'other' needs a description of the method; the named methods don't", () => {
    expect(checkDisposal({ method: "other", methodNote: null })).toEqual({ ok: false, error: "DISPOSAL_METHOD_NOTE_REQUIRED" });
    expect(checkDisposal({ method: "other", methodNote: "fosse fermée, chaux vive" }).ok).toBe(true);
    expect(checkDisposal({ method: "incineration", methodNote: null }).ok).toBe(true);
    expect(checkDisposal({ method: "sealedPit", methodNote: null }).ok).toBe(true);
  });

  it("offers the official means only, never routine burial (CQ4)", () => {
    expect(DISPOSAL_METHODS).toEqual(["incineration", "sealedPit", "authorizedSite", "other"]);
  });

  it("manure spread needs the 500 m (or composted) declaration; other destinations don't", () => {
    expect(checkManure({ destination: "spread", spreadDeclared: false })).toEqual({ ok: false, error: "SPREAD_DECLARATION_REQUIRED" });
    expect(checkManure({ destination: "spread" })).toEqual({ ok: false, error: "SPREAD_DECLARATION_REQUIRED" }); // a record sent before the declaration existed
    expect(checkManure({ destination: "spread", spreadDeclared: true }).ok).toBe(true);
    expect(checkManure({ destination: "stored" }).ok).toBe(true);
  });

  it("puts each day's dead and culled birds next to the birds disposed, newest day first, and each batch's (BS6, T138)", () => {
    const mortality = [
      { day: "2026-11-04", batchId: "b1", birds: 7 },
      { day: "2026-11-05", batchId: "b1", birds: 4 },
      { day: "2026-11-05", batchId: "b2", birds: 2 }, // another batch of the farm, same day
    ];
    const disposals = [
      { day: "2026-11-05", batchId: "b1", birds: 4 },
      { day: "2026-11-05", batchId: null, birds: 2 }, // no batch given: counts on the day only
      { day: "2026-11-03", batchId: "b2", birds: 5 },
    ];
    expect(disposalGaps(mortality, disposals)).toEqual([
      {
        day: "2026-11-05",
        dead: 6,
        disposed: 6,
        gap: 0,
        batches: [
          { batchId: "b1", dead: 4, disposed: 4, gap: 0 },
          { batchId: "b2", dead: 2, disposed: 0, gap: 2 },
          { batchId: null, dead: 0, disposed: 2, gap: -2 },
        ],
      },
      { day: "2026-11-04", dead: 7, disposed: 0, gap: 7, batches: [{ batchId: "b1", dead: 7, disposed: 0, gap: 7 }] },
      { day: "2026-11-03", dead: 0, disposed: 5, gap: -5, batches: [{ batchId: "b2", dead: 0, disposed: 5, gap: -5 }] },
    ]);
  });
});
