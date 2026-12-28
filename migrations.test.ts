import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// SPEC-m3 X5: existing data stays valid through every migration, no column is dropped or renamed. Prisma writes a
// rename as a drop and an add, so both are guarded. A new exception needs its line here, with its reason.
const ALLOWED: Record<string, { drops: number; reason: string }> = {
  "20261028114044_better_auth_and_rate_limit": { drops: 1, reason: "M1, before any farm data: User.phone became better-auth's phoneNumber" },
};

const DROP = /\bDROP\s+COLUMN\b/gi;
const RENAME = /\bRENAME\s+(?:COLUMN\s+)?"?\w+"?\s+TO\b/gi; // ALTER TABLE … RENAME [COLUMN] a TO b; not RENAME TO (a table)

describe("migrations (SPEC-m3 X5)", () => {
  const dirs = readdirSync(new URL("./prisma/migrations/", import.meta.url), { withFileTypes: true }).filter((d) => d.isDirectory());
  const sql = (dir: string) => readFileSync(new URL(`./prisma/migrations/${dir}/migration.sql`, import.meta.url), "utf8").replace(/--.*$/gm, "");

  it("reads every migration", () => expect(dirs.length).toBeGreaterThan(40));

  it("drops or renames no column, but for the allowed ones", () => {
    const found = Object.fromEntries(
      dirs.flatMap((d) => {
        const text = sql(d.name);
        const [drops, renames] = [text.match(DROP)?.length ?? 0, text.match(RENAME)?.length ?? 0];
        return drops + renames > 0 ? [[d.name, { drops, renames }]] : [];
      }),
    );
    expect(found).toEqual(Object.fromEntries(Object.entries(ALLOWED).map(([dir, { drops }]) => [dir, { drops, renames: 0 }])));
  });
});
