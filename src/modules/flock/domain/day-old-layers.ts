// SPEC-finance §9 "T125" (FC6; the accountant's opinion of 2026-12-16): a layer batch placed at age 0 is day-old chicks,
// not hens ready to lay. The placement only warns: their rearing belongs to a pullet batch transferred to lay (SPEC-m3 B13).
// The age typed at placement decides (SPEC-m3 B7); no age at which a pullet becomes a hen is assumed.
export const dayOldLayers = (species: string, ageAtPlacementDays: number) => species === "layer" && ageAtPlacementDays === 0;
