import type { Request, Response } from "express";
import { ENTITIES, type StoredFileDoc } from "../models/Asset";
import {
  INDENT_STATUSES,
  newIndentId,
  normalizeIndent,
  toApi,
  type IndentRaw,
} from "../models/Indent";
import * as repo from "../repositories/indentRepository";
import { ApiError } from "../middleware/errorHandler";
import { MAX_DOCS, type UploadedFiles } from "../middleware/upload";
import { destroyFile, uploadBuffer } from "../utils/cloudinaryUpload";
import { financialYear, nextPoNumber } from "../utils/poNumber";
import { buildIndentPdf } from "../utils/indentPdf";
import { buildIndentWorkbook } from "../utils/indentExcel";
import { extractIndentFromDocument } from "../utils/indentExtract";
import { EXTRACTABLE_TYPES } from "../utils/geminiDoc";

const PHOTO_FOLDER = "indents/photos";
const ATTACHMENT_FOLDER = "indents/attachments";
const MAX_ITEMS = 100;

const trim = (value: unknown): string => String(value ?? "").trim();

/** Accepts "1,250.50" as well as "1250.5" - people type money with commas. */
function toNumber(value: unknown): number {
  const n = Number(trim(value).replace(/,/g, ""));
  return Number.isFinite(n) ? n : NaN;
}

function toDate(value: unknown): Date | null {
  const s = trim(value);
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function parseJSON<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string") return (value as T) ?? fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

const isTrue = (value: unknown): boolean => value === true || trim(value) === "true";

function buildPayload(body: Record<string, unknown>) {
  const status = trim(body.status);
  return {
    entity: trim(body.entity).toUpperCase(),
    date: trim(body.date),
    status: (INDENT_STATUSES as readonly string[]).includes(status) ? status : "Draft",
    department: trim(body.department),
    requestedBy: trim(body.requestedBy),
    // Absent means "not sent" - an update then keeps what is stored.
    approvedBy: body.approvedBy === undefined ? undefined : trim(body.approvedBy),
    items: buildItems(body.items),
    notes: trim(body.notes),
  };
}


/**
 * The item rows, sent as a JSON array of { name, quantity, unitPrice }.
 * Fully blank rows (an "Add item" never filled in) are dropped; anything
 * half-filled is kept so validation can say what is missing.
 */
function buildItems(value: unknown): { name: string; quantity: number; unitPrice: number }[] {
  const rows = parseJSON<unknown[]>(value, []);
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((r): r is Record<string, unknown> => !!r && typeof r === "object")
    .map((r) => ({
      name: trim(r.name),
      quantity: toNumber(r.quantity),
      unitPrice: trim(r.unitPrice) === "" ? 0 : toNumber(r.unitPrice),
      blank: !trim(r.name) && !trim(r.quantity) && !trim(r.unitPrice),
    }))
    .filter((r) => !r.blank)
    .map(({ name, quantity, unitPrice }) => ({ name, quantity, unitPrice }));
}

function assertValid(p: ReturnType<typeof buildPayload>): void {
  if (!(ENTITIES as readonly string[]).includes(p.entity)) {
    throw new ApiError(400, "Pick the company (ENP or GCC)");
  }
  if (!toDate(p.date)) throw new ApiError(400, "Date is required");
  if (!p.items.length) throw new ApiError(400, "Add at least one item");
  if (p.items.length > MAX_ITEMS) throw new ApiError(400, `At most ${MAX_ITEMS} items per indent`);
  p.items.forEach((item, i) => {
    const row = `Item ${i + 1}`;
    if (!item.name) throw new ApiError(400, `${row}: name is required`);
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
      throw new ApiError(400, `${row}: quantity must be more than 0`);
    }
    if (!Number.isFinite(item.unitPrice) || item.unitPrice < 0) {
      throw new ApiError(400, `${row}: price must be a number, 0 or more`);
    }
  });
}

async function loadOr404(req: Request): Promise<IndentRaw> {
  const indent = await repo.getById(trim(req.params.id));
  if (!indent) throw new ApiError(404, "Indent not found");
  return indent;
}

/**
 * The next indent number for one company: "001/2026-27", restarting each April.
 * Same rules as PO numbers - each company counts on its own.
 */
function nextIndentNumber(all: IndentRaw[], entity: string, date: Date | null): string {
  const mine = all.filter((i) => i.entity === entity).map((i) => i.indentNumber);
  return nextPoNumber(mine, financialYear(date ?? new Date())).poNumber;
}

/**
 * Rebuilds the attachment list, the same way purchase orders do: the form
 * echoes back the publicIds to keep, in order; the file objects are looked up
 * on the stored record rather than trusted from the request. New uploads go
 * after the kept ones.
 */
async function buildAttachments(
  body: Record<string, unknown>,
  files: UploadedFiles | undefined,
  existing: StoredFileDoc[] = []
): Promise<{ list: StoredFileDoc[]; stale: StoredFileDoc[]; uploaded: StoredFileDoc[] }> {
  const storedById = new Map(existing.filter((f) => f.publicId).map((f) => [f.publicId, f]));

  const raw = body.attachmentIds;
  const keepIds = parseJSON<string[]>(raw, []).filter((id) => typeof id === "string");
  const kept =
    raw === undefined
      ? existing
      : keepIds.map((id) => storedById.get(id)).filter((f): f is StoredFileDoc => !!f);

  const incoming = files?.attachment ?? [];
  if (kept.length + incoming.length > MAX_DOCS) {
    throw new ApiError(400, `At most ${MAX_DOCS} attachments per indent`);
  }
  const uploaded = await Promise.all(incoming.map((f) => uploadBuffer(f, ATTACHMENT_FOLDER)));

  const keptIds = new Set(kept.map((f) => f.publicId));
  return {
    list: [...kept, ...uploaded],
    stale: existing.filter((f) => f.publicId && !keptIds.has(f.publicId)),
    uploaded,
  };
}

const removeFiles = (files: (StoredFileDoc | null | undefined)[]) =>
  Promise.all(files.filter(Boolean).map((f) => destroyFile(f!.publicId, f!.resourceType)));

/* ------------------------------------------------------------------ */
/* Filtering                                                           */
/* ------------------------------------------------------------------ */

/**
 * Filters: `entity`, `status`, `department`, `from` / `to` (yyyy-mm-dd,
 * inclusive) and `search` over number, item, notes, department and requester.
 * Shared by the list and the Excel export so they always agree.
 */
async function loadFiltered(query: Record<string, string | undefined>): Promise<IndentRaw[]> {
  const entity = trim(query.entity).toUpperCase();
  const status = trim(query.status);
  const department = trim(query.department).toLowerCase();
  const needle = trim(query.search).toLowerCase();
  const from = query.from ? new Date(`${query.from}T00:00:00.000Z`).getTime() : NaN;
  const to = query.to ? new Date(`${query.to}T23:59:59.999Z`).getTime() : NaN;

  const rows = (await repo.getAll()).filter((p) => {
    if (entity && p.entity !== entity) return false;
    if (status && p.status !== status) return false;
    if (department && p.department.trim().toLowerCase() !== department) return false;
    const t = p.date?.getTime();
    if (!Number.isNaN(from) && (t === undefined || t < from)) return false;
    if (!Number.isNaN(to) && (t === undefined || t > to)) return false;
    if (needle) {
      const hay = [
        p.indentNumber,
        ...p.items.map((i) => i.name),
        p.notes,
        p.department,
        p.requestedBy,
        p.approvedBy,
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });

  // Newest first; same-day indents in the order they were raised.
  rows.sort(
    (a, b) =>
      (b.date?.getTime() ?? 0) - (a.date?.getTime() ?? 0) ||
      b.createdAt.getTime() - a.createdAt.getTime()
  );
  return rows;
}

/* ------------------------------------------------------------------ */
/* GET /api/indents                                                    */
/* ------------------------------------------------------------------ */
export async function listIndents(req: Request, res: Response): Promise<void> {
  const rows = await loadFiltered(req.query as Record<string, string | undefined>);

  const byStatus = Object.fromEntries(INDENT_STATUSES.map((s) => [s, 0])) as Record<string, number>;
  for (const r of rows) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;

  res.json({
    success: true,
    data: rows.map(toApi),
    summary: {
      count: rows.length,
      totalAmount: Math.round(rows.reduce((sum, p) => sum + p.amount, 0) * 100) / 100,
      byStatus,
    },
  });
}

/* ------------------------------------------------------------------ */
/* GET /api/indents/export                                             */
/* ------------------------------------------------------------------ */
export async function exportIndents(req: Request, res: Response): Promise<void> {
  const rows = await loadFiltered(req.query as Record<string, string | undefined>);
  const workbook = await buildIndentWorkbook(rows.map(toApi));

  const now = new Date();
  const stamp = [
    String(now.getDate()).padStart(2, "0"),
    String(now.getMonth() + 1).padStart(2, "0"),
    now.getFullYear(),
  ].join("-");

  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="indents-${stamp}.xlsx"`);
  res.setHeader("Content-Length", String(workbook.length));
  res.send(workbook);
}

/* ------------------------------------------------------------------ */
/* GET /api/indents/meta/options                                       */
/* ------------------------------------------------------------------ */

/** Values already used - suggestions for the form and the department filter. */
export async function getIndentOptions(_req: Request, res: Response): Promise<void> {
  const all = await repo.getAll();
  const sorted = (values: string[]) =>
    Array.from(new Set(values.map((v) => v.trim()).filter(Boolean))).sort((a, b) =>
      a.localeCompare(b)
    );
  const distinct = (pick: (p: IndentRaw) => string) => sorted(all.map(pick));

  res.json({
    success: true,
    data: {
      departments: distinct((p) => p.department),
      requesters: distinct((p) => p.requestedBy),
      approvers: sorted(["Bharath", ...all.map((p) => p.approvedBy)]),
      items: sorted(all.flatMap((p) => p.items.map((i) => i.name))),
    },
  });
}

/* ------------------------------------------------------------------ */
/* GET /api/indents/meta/next-number?entity=&date=                     */
/* ------------------------------------------------------------------ */

/** A preview only - the number is actually assigned when the indent is saved. */
export async function getNextIndentNumber(req: Request, res: Response): Promise<void> {
  const q = req.query as Record<string, string | undefined>;
  const entity = trim(q.entity).toUpperCase();
  if (!(ENTITIES as readonly string[]).includes(entity)) {
    throw new ApiError(400, "Pick the company first (ENP or GCC)");
  }
  const indentNumber = nextIndentNumber(await repo.getAll(), entity, toDate(q.date));
  res.json({ success: true, data: { indentNumber, entity } });
}

/* ------------------------------------------------------------------ */
/* POST /api/indents/meta/extract                                      */
/* ------------------------------------------------------------------ */

/** Reads a bill/quotation and returns suggestions for the form. Saves nothing. */
export async function extractIndent(req: Request, res: Response): Promise<void> {
  const file = req.file as Express.Multer.File | undefined;
  if (!file) throw new ApiError(400, "Attach a PDF or photo to import from");
  if (!EXTRACTABLE_TYPES.has(file.mimetype)) {
    throw new ApiError(400, "Only PDF or image files (JPG, PNG, WEBP, HEIC) are supported");
  }
  const data = await extractIndentFromDocument(file.buffer, file.mimetype);
  res.json({ success: true, data });
}

/* ------------------------------------------------------------------ */
/* GET /api/indents/:id                                                */
/* ------------------------------------------------------------------ */
export async function getIndent(req: Request, res: Response): Promise<void> {
  res.json({ success: true, data: toApi(await loadOr404(req)) });
}

/* ------------------------------------------------------------------ */
/* POST /api/indents                                                   */
/* ------------------------------------------------------------------ */
export async function createIndent(req: Request, res: Response): Promise<void> {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const payload = buildPayload(body);
  assertValid(payload);

  const files = req.files as UploadedFiles | undefined;
  const photoFile = files?.photo?.[0];
  const [photo, attachments] = await Promise.all([
    photoFile ? uploadBuffer(photoFile, PHOTO_FOLDER) : Promise.resolve(null),
    buildAttachments(body, files),
  ]);

  const now = new Date();
  const indent = normalizeIndent({
    ...payload,
    id: newIndentId(),
    indentNumber: nextIndentNumber(await repo.getAll(), payload.entity, toDate(payload.date)),
    photo,
    attachments: attachments.list,
    createdAt: now,
    updatedAt: now,
  });

  try {
    await repo.create(indent);
  } catch (err) {
    // The record never landed, so its files would be orphaned on Cloudinary.
    await removeFiles([photo, ...attachments.uploaded]);
    throw err;
  }

  res.status(201).json({
    success: true,
    message: `Indent ${indent.indentNumber} created`,
    data: toApi(indent),
  });
}

/* ------------------------------------------------------------------ */
/* PUT /api/indents/:id                                                */
/* ------------------------------------------------------------------ */

/**
 * A new photo replaces the old one; `removePhoto=true` with no new file clears
 * it. Attachments follow `attachmentIds` + new uploads. Moving an indent to the
 * other company gives it the next number in that company's series.
 */
export async function updateIndent(req: Request, res: Response): Promise<void> {
  const existing = await loadOr404(req);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const payload = buildPayload(body);
  assertValid(payload);

  const files = req.files as UploadedFiles | undefined;
  const photoFile = files?.photo?.[0];
  const [uploadedPhoto, attachments] = await Promise.all([
    photoFile ? uploadBuffer(photoFile, PHOTO_FOLDER) : Promise.resolve(null),
    buildAttachments(body, files, existing.attachments),
  ]);

  let photo = existing.photo;
  if (uploadedPhoto) photo = uploadedPhoto;
  else if (isTrue(body.removePhoto)) photo = null;
  const stalePhoto = existing.photo && photo !== existing.photo ? existing.photo : null;

  const indentNumber =
    payload.entity !== existing.entity || !existing.indentNumber
      ? nextIndentNumber(await repo.getAll(), payload.entity, toDate(payload.date))
      : existing.indentNumber;

  const indent = normalizeIndent({
    ...payload,
    approvedBy: payload.approvedBy ?? existing.approvedBy,
    id: existing.id,
    indentNumber,
    photo,
    attachments: attachments.list,
    createdAt: existing.createdAt,
    updatedAt: new Date(),
  });

  try {
    await repo.replace(indent);
  } catch (err) {
    await removeFiles([uploadedPhoto, ...attachments.uploaded]);
    throw err;
  }

  await removeFiles([stalePhoto, ...attachments.stale]);
  res.json({ success: true, message: "Indent updated", data: toApi(indent) });
}

/* ------------------------------------------------------------------ */
/* PATCH /api/indents/:id/status                                       */
/* ------------------------------------------------------------------ */
export async function setIndentStatus(req: Request, res: Response): Promise<void> {
  const existing = await loadOr404(req);
  const status = trim((req.body as Record<string, unknown> | undefined)?.status);
  if (!(INDENT_STATUSES as readonly string[]).includes(status)) {
    throw new ApiError(400, `Unknown status "${status}"`);
  }

  const indent = normalizeIndent({ ...existing, status, updatedAt: new Date() });
  await repo.replace(indent);
  res.json({ success: true, message: `Marked ${status}`, data: toApi(indent) });
}

/* ------------------------------------------------------------------ */
/* DELETE /api/indents/:id                                             */
/* ------------------------------------------------------------------ */
export async function deleteIndent(req: Request, res: Response): Promise<void> {
  const existing = await loadOr404(req);
  await repo.remove(existing.id);
  await removeFiles([existing.photo, ...existing.attachments]);
  res.json({ success: true, message: `Indent ${existing.indentNumber || existing.items[0]?.name || ""} deleted` });
}

/* ------------------------------------------------------------------ */
/* GET /api/indents/:id/pdf                                            */
/* ------------------------------------------------------------------ */
export async function getIndentPdf(req: Request, res: Response): Promise<void> {
  const indent = await loadOr404(req);
  const pdf = await buildIndentPdf(toApi(indent));
  const safe = (indent.indentNumber || "indent").replace(/[^A-Za-z0-9._-]/g, "-");

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="Indent-${indent.entity}-${safe}.pdf"`);
  res.setHeader("Content-Length", String(pdf.length));
  res.send(pdf);
}
