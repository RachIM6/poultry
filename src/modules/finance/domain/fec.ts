import { typedCentimes } from "@/lib/kernel/money";
import type { Line } from "@/modules/finance/domain/entry";
import type { EntryTags } from "@/modules/finance/domain/export";

// SPEC-finance FC10 (T118, T123): the entries as a "fichier des écritures comptables" (FEC). The technical layer is
// that of article A47 A-1 of the French LPF (VI 1°, VII 1° and 4°, IX, XII), which Sage 100 and EBP import; its 18
// fields are, in the same order, those of CNC avis n° 24 (Morocco, 2023), annex point 3, whose names the fiscal-year
// FEC uses (FQ10). The month's file keeps A47 A-1's names: a checking export. docs/studies/accountant-import-format.md

/**
 * An entry, `validated` the farm day it was posted. `opening`: one of the fiscal year's opening entries (the
 * à-nouveaux, the close entries' reversals, and their FN7 cancellations), numbered first on the year's first day.
 */
export type FecEntry = { id: string; day: string; journal: string; label: string; lines: readonly Line[]; piece?: string | null; validated: string; opening?: boolean };

const JOURNALS: Record<string, string> = { AC: "Achats", VT: "Ventes", CA: "Caisse", BQ: "Banque", EF: "Effets et chèques", OD: "Opérations diverses" };

// VII 1°: the 18 fields in order, then (allowed: "les dix-huit premières informations") FN18's analytic tags.
const HEADER = ["JournalCode", "JournalLib", "EcritureNum", "EcritureDate", "CompteNum", "CompteLib", "CompAuxNum", "CompAuxLib", "PieceRef", "PieceDate", "EcritureLib", "Debit", "Credit", "EcritureLet", "DateLet", "ValidDate", "Montantdevise", "Idevise", "Tiers", "Ferme", "Batiment", "Lot"];
// CNC avis n° 24, annex point 3 (page 5 of the annex): the same 18 fields under their Moroccan names ("au minimum",
// so FN18's tags may follow). The scan prints "Num _Ecriture", "Num _Compte", "Num _Compte_Aux": read without the space.
const AVIS_24 = ["Code_Journal", "Libelle_Journal", "Num_Ecriture", "Date_Ecriture", "Num_Compte", "Libelle_Compte", "Num_Compte_Aux", "Libelle_Compte_Aux", "Ref_Piece", "Date_Piece", "Libelle_Ecriture", "Montant_Debit", "Montant_Credit", "Lettrage_Ecriture", "Date_Lettrage", "Date_Validation", "Montant_Devise", "Id_devise", "Tiers", "Ferme", "Batiment", "Lot"];

const date = (day: string) => day.replaceAll("-", ""); // XII 4°: AAAAMMJJ, no separator
const text = (s: string) => s.replace(/[\t\r\n]+/g, " "); // VI 1° c: the tab separates fields, so never inside one

/**
 * The FEC as text, to be written in UTF-8 without BOM (XII 1°): a tab between fields (VI 1° c), CRLF between records
 * (VI 1° a), the field names on the first line (VII 4°), amounts with a decimal comma and no thousands separator,
 * both Debit and Credit filled (XII 2°). EcritureNum runs 1, 2, 3… over the file in validation order; PieceRef is the
 * FN18 "Pièce" (a manual entry's piece, else the entry id, which names its receipt in the zip); PieceDate is the
 * entry's day. No sub-ledger accounts, lettering or foreign currency yet: those fields stay blank, as allowed.
 */
export function toFec(entries: readonly FecEntry[], labels: Record<string, string>, tags: EntryTags = new Map(), header = HEADER): string {
  const rows = entries.flatMap((e, i) =>
    e.lines.map((l) => [e.journal, JOURNALS[e.journal] ?? e.journal, String(i + 1), date(e.day), l.account, labels[l.account] ?? "", "", "", e.piece || e.id, date(e.day), e.label, typedCentimes(l.debit), typedCentimes(l.credit), "", "", date(e.validated), "", "", ...(tags.get(e.id) ?? ["", "", "", ""])]),
  );
  return [header, ...rows].map((r) => r.map(text).join("\t")).join("\r\n") + "\r\n";
}

/** IX's name, SirenFECAAAAMMJJ, without the Siren (a French register number; the entity has none): the period's last day. */
export const fecFileName = (lastDay: string) => `FEC${date(lastDay)}.txt`;

/**
 * FQ10 (T123): the fiscal year's FEC, CNC avis n° 24: every journal, one Num_Ecriture per entry, "chronologique,
 * croissante, sans rupture" over the year. The entry's day (Date_Ecriture) drives the order, so an entry posted late
 * for an earlier day, or moved to the first open month (FN5), takes its day's place; on the year's first day the
 * opening entries come first; within a day, the order `entries` come in, which is the posting order (the sort is stable).
 */
export function toYearFec(entries: readonly FecEntry[], labels: Record<string, string>, tags: EntryTags = new Map()): string {
  const chronological = [...entries].sort((a, b) => a.day.localeCompare(b.day) || Number(!!b.opening) - Number(!!a.opening));
  return toFec(chronological, labels, tags, AVIS_24);
}
