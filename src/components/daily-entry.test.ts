import { describe, expect, it } from "vitest";
import { lastFeed, openDay, savedFields, unsaved } from "@/components/daily-entry";
import type { DailyEntryDto, DayFields } from "@/modules/flock/shared";

// The demo rehearsal: day 24 of a batch on grower opened on the starter, and 850 kg came out of the starter's 258 kg.
const entry = (day: string, stockItemId: string | null): DailyEntryDto =>
  ({ id: day, batchId: "b", day, dead: 0, deathCause: null, culled: 0, feed: stockItemId ? { stockItemId, grams: 1000 } : null, waterMl: null, note: null }) as DailyEntryDto;

describe("lastFeed", () => {
  const entries = [entry("2026-11-10", "starter"), entry("2026-11-20", "grower"), entry("2026-11-21", null), entry("2026-11-24", "finisher")];

  it("is the feed of the latest earlier day that had one", () => {
    expect(lastFeed(entries, "2026-11-22")).toBe("grower");
    expect(lastFeed(entries, "2026-11-25")).toBe("finisher");
  });

  it("is none before the first day with feed", () => {
    expect(lastFeed(entries, "2026-11-10")).toBeUndefined();
    expect(lastFeed([], "2026-11-10")).toBeUndefined();
  });
});

// Mobile review: a draft is what the form holds when it differs from the saved day; a missing day's link opens that day.
describe("drafts", () => {
  const saved = savedFields({ dead: 3, deathCause: "heat", culled: 0, feed: { stockItemId: "grower", grams: 85_500 }, waterMl: null, note: null }, "starter");

  it("reads a saved day as the form shows it", () => {
    expect(saved).toEqual({ dead: "3", cause: "heat", culled: "", feedItem: "grower", feedKg: "85,5", water: "", note: "" });
    expect(savedFields(null, "starter")).toEqual({ dead: "", cause: "unknown", culled: "", feedItem: "starter", feedKg: "", water: "", note: "" });
  });

  it("keeps the form only when a field differs from the saved day", () => {
    expect(unsaved({ ...saved }, saved)).toBeNull();
    expect(unsaved({ ...saved, note: "toux" }, saved)).toEqual({ ...saved, note: "toux" });
    expect(unsaved({ ...saved, dead: "" }, saved)).not.toBeNull();
  });

  // T129: the exceptional-mortality box is a field of the owner's or manager's form; FormData leaves it out unticked.
  it("counts the exceptional-mortality box as typed, on the form that shows it only", () => {
    const flagged: DayFields = { dead: 3, deathCause: "heat", deathExceptional: true, culled: 0, feed: null, waterMl: null, note: null };
    const unticked = { dead: "3", cause: "heat", culled: "", feedItem: "starter", feedKg: "", water: "", note: "" };
    const ticked = savedFields(flagged, "starter", true);
    expect(ticked).toEqual({ ...unticked, exceptional: "on" }); // opens ticked, as a draft read from FormData does
    expect(unsaved(unticked, ticked)).not.toBeNull(); // unticked
    expect(unsaved(ticked, unticked)).not.toBeNull(); // ticked right after a save that sent it unticked
    expect(savedFields(flagged, "starter")).toEqual(unticked); // a worker's form has no box: a flagged day isn't typed
  });

  it("opens a link's day within the batch, else today", () => {
    expect(openDay("?day=2026-11-20", "2026-11-18", "2026-11-30")).toBe("2026-11-20");
    expect(openDay("?tab=saisie", "2026-11-18", "2026-11-30")).toBe("2026-11-30");
    expect(openDay("?day=2026-11-17", "2026-11-18", "2026-11-30")).toBe("2026-11-30"); // before placement
    expect(openDay("?day=2026-12-01", "2026-11-18", "2026-11-30")).toBe("2026-11-30"); // in the future
    expect(openDay("?day=20-11-2026", "2026-11-18", "2026-11-30")).toBe("2026-11-30");
  });
});
