import { isSameOriginRequest } from "@/lib/security/csrf";
import { readCapped } from "@/lib/security/body";
import { consume } from "@/lib/security/rate-limit";
import { z } from "zod";
import { attachRodentProof } from "@/modules/biosecurity";
import { attachDocumentFile, storeFile } from "@/modules/documents";
import { FILE_PURPOSES, MAX_FILE_BYTES, type FilePurpose } from "@/modules/documents/shared";
import { attachExpenseReceipt, attachFixedAssetReceipt, attachManualEntryReceipt, attachValueProof } from "@/modules/finance";
import { getWriteContext } from "@/modules/identity";

// STORAGE_FULL is 413, not 507: the organisation's quota refuses this content, the server isn't failing. A 5xx would
// trip server-error alerts and invite retries; the message key tells it apart from one oversized file.
const STATUS: Record<string, number> = { FORBIDDEN: 403, NOT_FOUND: 404, FILE_TOO_LARGE: 413, STORAGE_FULL: 413, FILE_TYPE_NOT_ALLOWED: 415 }; // else 409: already attached
const error = (messageKey: string, status: number, headers?: HeadersInit) => Response.json({ ok: false, messageKey }, { status, headers });

// Each purpose's record: the query parameter naming it, and the module function attaching the file to it.
const TARGET = {
  proof: ["rodentCheck", attachRodentProof],
  document: ["document", attachDocumentFile],
  receipt: ["expense", attachExpenseReceipt],
} as const satisfies Record<FilePurpose, readonly [string, unknown]>;
// Receipts of other finance records, named by their query parameter.
const OTHER_RECEIPTS = { manualEntry: attachManualEntryReceipt, fixedAsset: attachFixedAssetReceipt, yearEndValue: attachValueProof } as const;

// SPEC-m2-compliance DC2, ADR-011: POST ?purpose=document&document=<id> (DC1), ?purpose=proof&rodentCheck=<id> (BS8)
// or ?purpose=receipt&expense=<id> (SPEC-finance FN10), &manualEntry=<id> (FCX3), &fixedAsset=<id> (FC1) or
// &yearEndValue=<id> (FC4, FQ20: a batch's price proof at the close, T130), with the file
// itself as the body (no multipart), so the size is capped while reading. The type comes from the bytes
// (documents/domain/file.ts), not from the request. The file is attached to its record in the transaction that stores
// it, so a record only ever points at a file this organisation has just uploaded, and a refused attach keeps no bytes.
export async function POST(req: Request) {
  if (!isSameOriginRequest(req)) return error("errors.FORBIDDEN", 403);
  const ctx = await getWriteContext(req.headers); // read-only once the organisation left (docs/data-requests.md)
  if (!ctx.ok) return error(`errors.${ctx.error}`, ctx.error === "ORGANIZATION_LEFT" ? 403 : 401);
  const query = new URL(req.url).searchParams;
  const purpose = query.get("purpose");
  if (!FILE_PURPOSES.includes(purpose as FilePurpose)) return error("errors.INVALID_INPUT", 400);
  const owner = purpose === "receipt" ? (["manualEntry", "fixedAsset", "yearEndValue"] as const).find((k) => query.has(k)) : undefined;
  const [param, attach] = owner ? ([owner, OTHER_RECEIPTS[owner]] as const) : TARGET[purpose as FilePurpose];
  const target = z.uuid().safeParse(query.get(param));
  if (!target.success) return error("errors.INVALID_INPUT", 400);
  if ((await consume("fileUpload", { user: ctx.value.userId })).length > 0) return error("errors.TOO_MANY_REQUESTS", 429, { "Retry-After": "3600" });
  const bytes = await readCapped(req, MAX_FILE_BYTES);
  if (bytes === null) return error("errors.FILE_TOO_LARGE", 413);
  const stored = await storeFile(ctx.value, purpose as FilePurpose, bytes, (tx, fileId) => attach(ctx.value, target.data, fileId, tx));
  if (!stored.ok) return error(`errors.${stored.error}`, STATUS[stored.error] ?? 409);
  return Response.json({ ok: true, id: stored.value.id }, { status: 201 });
}
