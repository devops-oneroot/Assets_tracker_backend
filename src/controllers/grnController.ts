import type { Request, Response } from "express";
import type { StoredFileDoc } from "../models/Asset";
import {
  grnTotals,
  newGrnId,
  normalizeGrn,
  toApi,
  type GoodsReceiptRaw,
  type GrnItemDoc,
} from "../models/GoodsReceipt";
import {
  normalizePurchaseOrder,
  parseId as parsePoId,
  toApi as poToApi,
  type PoItemApi,
  type PurchaseOrderRaw,
} from "../models/PurchaseOrder";
import * as repo from "../repositories/grnRepository";
import * as poRepo from "../repositories/purchaseOrderRepository";
import { ApiError } from "../middleware/errorHandler";
import { MAX_DOCS, type UploadedFiles } from "../middleware/upload";
import { destroyFile, uploadBuffer } from "../utils/cloudinaryUpload";
import { financialYear, nextPoNumber } from "../utils/poNumber";
import { buildGrnPdf } from "../utils/grnPdf";
import { buildGrnWorkbook } from "../utils/grnExcel";

const ATTACHMENT_FOLDER = "grns";
/** Quantities are compared with this much slack, so 0.1 + 0.2 never blocks a receipt. */
const EPSILON = 0.0005;

const trim = (value: unknown): string => String(value ?? "").trim();
const round3 = (n: number): number => Math.round(n * 1000) / 1000;

function toNumber(value: unknown): number {
  const s = trim(value).replace(/,/g, "");
  if (!s) return 0;
  const n = Number(s);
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

function idParam(req: Request): string {
  const raw = String(req.params.id ?? "");
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

async function loadOr404(req: Request): Promise<GoodsReceiptRaw> {
  const grn = await repo.getById(idParam(req));
  if (!grn) throw new ApiError(404, "GRN not found");
  return grn;
}

async function loadPo(poId: string): Promise<PurchaseOrderRaw> {
  const key = parsePoId(poId);
  if (!key.entity || !key.poNumber) throw new ApiError(400, "Pick the purchase order to receive against");
  const po = await poRepo.getByKey(key);
  if (!po) throw new ApiError(404, `Purchase order ${key.poNumber} (${key.entity}) not found`);
  return po;
}

/* ------------------------------------------------------------------ */
/* What has been received against a PO                                 */
/* ------------------------------------------------------------------ */

interface PoLine {
  poItemId: string;
  label: string;
  name: string;
  description: string;
  hsnCode: string;
  unit: string;
  orderedQty: number;
  price: number;
}

/** The PO's receivable lines: every priced line, with its printed S.No. */
function poLines(po: PurchaseOrderRaw): PoLine[] {
  // PurchaseOrderApi intersects the stored and API item types; the API one
  // (with its printed label) is what toApi actually returns.
  return (poToApi(po).items as PoItemApi[])
    .filter((i) => i.kind !== "heading" && i.quantity > 0)
    .map((i) => ({
      poItemId: i._id,
      label: i.label,
      name: i.name,
      description: i.description,
      hsnCode: i.hsnCode,
      unit: i.unit,
      orderedQty: i.quantity,
      price: i.price,
    }));
}

/** Accepted / received / rejected so far, per PO line, across the given GRNs. */
function totalsByLine(grns: GoodsReceiptRaw[]) {
  const map = new Map<string, { accepted: number; received: number; rejected: number }>();
  for (const g of grns) {
    for (const i of g.items) {
      const t = map.get(i.poItemId) ?? { accepted: 0, received: 0, rejected: 0 };
      t.accepted += i.acceptedQty;
      t.received += i.receivedQty;
      t.rejected += i.rejectedQty;
      map.set(i.poItemId, t);
    }
  }
  return map;
}

/**
 * The PO's lines with how much is already accepted and how much is still due.
 * `excludeId` leaves one GRN out - the one being edited - so its own quantities
 * count as available again.
 */
async function receiptStatus(po: PurchaseOrderRaw, excludeId?: string) {
  const grns = (await repo.getForPo(po.entity, po.poNumber)).filter((g) => g.id !== excludeId);
  const done = totalsByLine(grns);
  const lines = poLines(po).map((l) => {
    const t = done.get(l.poItemId) ?? { accepted: 0, received: 0, rejected: 0 };
    return {
      ...l,
      acceptedQty: round3(t.accepted),
      rejectedQty: round3(t.rejected),
      pendingQty: round3(Math.max(0, l.orderedQty - t.accepted)),
    };
  });
  return { lines, grns };
}

/**
 * Moves the PO's status to match what has been accepted against it: every line
 * fully in -> Received, some -> Partially Received. If the last receipt is
 * deleted, an order the GRNs had moved on goes back to Approved. Cancelled
 * orders, and orders with nothing received that were never auto-moved, are
 * left exactly as they are.
 */
async function syncPoStatus(entity: string, poNumber: string): Promise<string | null> {
  const po = await poRepo.getByKey({ entity, poNumber });
  if (!po || po.status === "Cancelled") return po?.status ?? null;

  const { lines } = await receiptStatus(po);
  const any = lines.some((l) => l.acceptedQty > EPSILON);
  const full = lines.length > 0 && lines.every((l) => l.pendingQty <= EPSILON);

  let next: string = po.status;
  if (full) next = "Received";
  else if (any) next = "Partially Received";
  else if (po.status === "Received" || po.status === "Partially Received") next = "Approved";

  if (next !== po.status) {
    await poRepo.replace(normalizePurchaseOrder({ ...po, status: next, updatedAt: new Date() }));
  }
  return next;
}

/* ------------------------------------------------------------------ */
/* Building a GRN from the request                                     */
/* ------------------------------------------------------------------ */

function buildHeader(body: Record<string, unknown>) {
  return {
    date: toDate(body.date),
    invoiceNumber: trim(body.invoiceNumber),
    invoiceDate: toDate(body.invoiceDate),
    challanNumber: trim(body.challanNumber),
    vehicleNumber: trim(body.vehicleNumber).toUpperCase(),
    receivedBy: trim(body.receivedBy),
    inspectedBy: trim(body.inspectedBy),
    notes: trim(body.notes),
  };
}

/**
 * The GRN's lines. The client sends only which PO line and how much; the
 * item details and rate are copied from the PO itself, never trusted from the
 * request. Each line's acceptance is checked against what is still pending.
 */
function buildLines(
  body: Record<string, unknown>,
  status: Awaited<ReturnType<typeof receiptStatus>>,
  existing: GrnItemDoc[] = []
): GrnItemDoc[] {
  const rows = parseJSON<unknown[]>(body.items, []);
  if (!Array.isArray(rows)) throw new ApiError(400, "Items must be a list");

  const byId = new Map(status.lines.map((l) => [l.poItemId, l]));
  const previous = new Map(existing.map((i) => [i.poItemId, i]));
  const seen = new Set<string>();
  const out: GrnItemDoc[] = [];

  for (const r of rows) {
    if (!r || typeof r !== "object") continue;
    const row = r as Record<string, unknown>;
    const poItemId = trim(row.poItemId);
    const receivedQty = toNumber(row.receivedQty);
    const rejectedQty = toNumber(row.rejectedQty);
    if (!poItemId) continue;
    if (receivedQty === 0 && rejectedQty === 0) continue; // not on this delivery

    const line = byId.get(poItemId);
    // A line since removed from the PO can still be edited on an older GRN,
    // from the copy it kept; it just no longer has anything "pending".
    const snapshot = line ?? previous.get(poItemId);
    if (!snapshot) throw new ApiError(400, "One of the lines is not on this purchase order");
    if (seen.has(poItemId)) throw new ApiError(400, `Line ${snapshot.label} appears twice`);
    seen.add(poItemId);

    const what = `Line ${snapshot.label} (${snapshot.name || "item"})`;
    if (!Number.isFinite(receivedQty) || receivedQty < 0) {
      throw new ApiError(400, `${what}: received quantity must be 0 or more`);
    }
    if (!Number.isFinite(rejectedQty) || rejectedQty < 0) {
      throw new ApiError(400, `${what}: rejected quantity must be 0 or more`);
    }
    if (rejectedQty > receivedQty + EPSILON) {
      throw new ApiError(400, `${what}: cannot reject more than was received`);
    }

    const acceptedQty = round3(receivedQty - rejectedQty);
    const pending = line ? line.pendingQty : (previous.get(poItemId)?.acceptedQty ?? 0);
    if (acceptedQty > pending + EPSILON) {
      const unit = snapshot.unit ? ` ${snapshot.unit}` : "";
      throw new ApiError(
        400,
        `${what}: only ${pending}${unit} still to receive, but ${acceptedQty}${unit} accepted`
      );
    }

    out.push({
      poItemId,
      label: snapshot.label,
      name: snapshot.name,
      description: snapshot.description,
      hsnCode: snapshot.hsnCode,
      unit: snapshot.unit,
      orderedQty: snapshot.orderedQty,
      price: snapshot.price,
      receivedQty,
      rejectedQty,
      acceptedQty,
      acceptedValue: 0, // worked out by normalizeGrn
      remarks: trim(row.remarks),
    });
  }

  if (!out.length) throw new ApiError(400, "Enter the received quantity for at least one line");
  return out;
}

/** Same keep-and-append rule as purchase orders and indents. */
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
    throw new ApiError(400, `At most ${MAX_DOCS} attachments per GRN`);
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

function nextGrnNumber(all: GoodsReceiptRaw[], entity: string, date: Date | null): string {
  const mine = all.filter((g) => g.entity === entity).map((g) => g.grnNumber);
  return nextPoNumber(mine, financialYear(date ?? new Date())).poNumber;
}

/* ------------------------------------------------------------------ */
/* Filtering                                                           */
/* ------------------------------------------------------------------ */

async function loadFiltered(query: Record<string, string | undefined>): Promise<GoodsReceiptRaw[]> {
  const entity = trim(query.entity).toUpperCase();
  const needle = trim(query.search).toLowerCase();
  const po = trim(query.po);
  const poKey = po ? parsePoId(po) : null;
  const from = query.from ? new Date(`${query.from}T00:00:00.000Z`).getTime() : NaN;
  const to = query.to ? new Date(`${query.to}T23:59:59.999Z`).getTime() : NaN;

  const rows = (await repo.getAll()).filter((g) => {
    if (entity && g.entity !== entity) return false;
    if (poKey && (g.entity !== poKey.entity || g.poNumber !== poKey.poNumber)) return false;
    const t = g.date?.getTime();
    if (!Number.isNaN(from) && (t === undefined || t < from)) return false;
    if (!Number.isNaN(to) && (t === undefined || t > to)) return false;
    if (needle) {
      const hay = [
        g.grnNumber,
        g.poNumber,
        g.supplierName,
        g.vendorCode,
        g.invoiceNumber,
        g.challanNumber,
        g.vehicleNumber,
        g.receivedBy,
        g.inspectedBy,
        ...g.items.map((i) => i.name),
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });

  rows.sort(
    (a, b) =>
      (b.date?.getTime() ?? 0) - (a.date?.getTime() ?? 0) ||
      b.createdAt.getTime() - a.createdAt.getTime()
  );
  return rows;
}

/* ------------------------------------------------------------------ */
/* GET /api/grns                                                       */
/* ------------------------------------------------------------------ */
export async function listGrns(req: Request, res: Response): Promise<void> {
  const rows = await loadFiltered(req.query as Record<string, string | undefined>);
  const acceptedValue = rows.reduce((s, g) => s + grnTotals(g).acceptedValue, 0);
  res.json({
    success: true,
    data: rows.map(toApi),
    summary: { count: rows.length, acceptedValue: Math.round(acceptedValue * 100) / 100 },
  });
}

/* ------------------------------------------------------------------ */
/* GET /api/grns/export                                                */
/* ------------------------------------------------------------------ */
export async function exportGrns(req: Request, res: Response): Promise<void> {
  const rows = await loadFiltered(req.query as Record<string, string | undefined>);
  const workbook = await buildGrnWorkbook(rows.map(toApi));
  const now = new Date();
  const stamp = [
    String(now.getDate()).padStart(2, "0"),
    String(now.getMonth() + 1).padStart(2, "0"),
    now.getFullYear(),
  ].join("-");
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="grns-${stamp}.xlsx"`);
  res.setHeader("Content-Length", String(workbook.length));
  res.send(workbook);
}

/* ------------------------------------------------------------------ */
/* GET /api/grns/meta/open-pos                                         */
/* ------------------------------------------------------------------ */

/** Orders that can still be received against: not cancelled, something pending. */
export async function listOpenPos(_req: Request, res: Response): Promise<void> {
  const [orders, grns] = await Promise.all([poRepo.getAll(), repo.getAll()]);
  const byPo = new Map<string, GoodsReceiptRaw[]>();
  for (const g of grns) {
    const k = `${g.entity}~${g.poNumber}`;
    byPo.set(k, [...(byPo.get(k) ?? []), g]);
  }

  const open = orders
    .filter((po) => po.status !== "Cancelled")
    .map((po) => {
      const done = totalsByLine(byPo.get(`${po.entity}~${po.poNumber}`) ?? []);
      const lines = poLines(po);
      const pendingLines = lines.filter(
        (l) => l.orderedQty - (done.get(l.poItemId)?.accepted ?? 0) > EPSILON
      ).length;
      const api = poToApi(po);
      return {
        id: api.id,
        poNumber: po.poNumber,
        entity: po.entity,
        poDate: po.poDate,
        status: po.status,
        supplierName: po.supplier.name,
        grandTotal: api.totals.grandTotal,
        lineCount: lines.length,
        pendingLines,
      };
    })
    .filter((p) => p.pendingLines > 0)
    .sort((a, b) => (b.poDate?.getTime() ?? 0) - (a.poDate?.getTime() ?? 0));

  res.json({ success: true, data: open });
}

/* ------------------------------------------------------------------ */
/* GET /api/grns/meta/po/:poId?exclude=<grnId>                         */
/* ------------------------------------------------------------------ */

/** One PO's lines with ordered / already accepted / pending, and its GRNs. */
export async function getPoReceipts(req: Request, res: Response): Promise<void> {
  const po = await loadPo(idParam(req));
  const exclude = trim((req.query as Record<string, string | undefined>).exclude) || undefined;
  const { lines, grns } = await receiptStatus(po, exclude);
  const api = poToApi(po);

  res.json({
    success: true,
    data: {
      po: {
        id: api.id,
        poNumber: po.poNumber,
        entity: po.entity,
        poDate: po.poDate,
        status: po.status,
        supplierName: po.supplier.name,
        supplierGst: po.supplier.gstNumber,
        vendorCode: po.vendorCode,
      },
      lines,
      grns: grns
        .sort((a, b) => (a.date?.getTime() ?? 0) - (b.date?.getTime() ?? 0))
        .map(toApi),
    },
  });
}

/* ------------------------------------------------------------------ */
/* GET /api/grns/meta/next-number?entity=&date=                        */
/* ------------------------------------------------------------------ */
export async function getNextGrnNumber(req: Request, res: Response): Promise<void> {
  const q = req.query as Record<string, string | undefined>;
  const entity = trim(q.entity).toUpperCase();
  if (!entity) throw new ApiError(400, "Pick the purchase order first");
  const grnNumber = nextGrnNumber(await repo.getAll(), entity, toDate(q.date));
  res.json({ success: true, data: { grnNumber, entity } });
}

/* ------------------------------------------------------------------ */
/* GET /api/grns/:id                                                   */
/* ------------------------------------------------------------------ */
export async function getGrn(req: Request, res: Response): Promise<void> {
  res.json({ success: true, data: toApi(await loadOr404(req)) });
}

/* ------------------------------------------------------------------ */
/* POST /api/grns                                                      */
/* ------------------------------------------------------------------ */
export async function createGrn(req: Request, res: Response): Promise<void> {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const po = await loadPo(trim(body.poId));
  if (po.status === "Cancelled") throw new ApiError(400, `PO ${po.poNumber} is cancelled`);

  const header = buildHeader(body);
  if (!header.date) throw new ApiError(400, "Enter the date the goods were received");

  const status = await receiptStatus(po);
  const items = buildLines(body, status);
  const attachments = await buildAttachments(body, req.files as UploadedFiles | undefined);

  const now = new Date();
  const grn = normalizeGrn({
    ...header,
    id: newGrnId(),
    grnNumber: nextGrnNumber(await repo.getAll(), po.entity, header.date),
    entity: po.entity,
    poNumber: po.poNumber,
    poDate: po.poDate,
    supplierName: po.supplier.name,
    supplierGst: po.supplier.gstNumber,
    vendorCode: po.vendorCode,
    items,
    attachments: attachments.list,
    createdAt: now,
    updatedAt: now,
  });

  try {
    await repo.create(grn);
  } catch (err) {
    await removeFiles(attachments.uploaded);
    throw err;
  }

  const poStatus = await syncPoStatus(grn.entity, grn.poNumber);
  res.status(201).json({
    success: true,
    message: `GRN ${grn.grnNumber} created${poStatus ? ` - PO ${grn.poNumber} is now ${poStatus}` : ""}`,
    data: toApi(grn),
  });
}

/* ------------------------------------------------------------------ */
/* PUT /api/grns/:id                                                   */
/* ------------------------------------------------------------------ */
export async function updateGrn(req: Request, res: Response): Promise<void> {
  const existing = await loadOr404(req);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const po = await loadPo(`${existing.entity}~${existing.poNumber}`);

  const header = buildHeader(body);
  if (!header.date) throw new ApiError(400, "Enter the date the goods were received");

  const status = await receiptStatus(po, existing.id);
  const items = buildLines(body, status, existing.items);
  const attachments = await buildAttachments(
    body,
    req.files as UploadedFiles | undefined,
    existing.attachments
  );

  const grn = normalizeGrn({
    ...existing,
    ...header,
    items,
    attachments: attachments.list,
    updatedAt: new Date(),
  });

  try {
    await repo.replace(grn);
  } catch (err) {
    await removeFiles(attachments.uploaded);
    throw err;
  }
  await removeFiles(attachments.stale);

  const poStatus = await syncPoStatus(grn.entity, grn.poNumber);
  res.json({
    success: true,
    message: `GRN updated${poStatus ? ` - PO ${grn.poNumber} is ${poStatus}` : ""}`,
    data: toApi(grn),
  });
}

/* ------------------------------------------------------------------ */
/* POST /api/grns/:id/attachments                                      */
/* ------------------------------------------------------------------ */

/** Adds files (e.g. the signed GRN) without touching the quantities. */
export async function addGrnAttachments(req: Request, res: Response): Promise<void> {
  const existing = await loadOr404(req);
  const files = (req.files as UploadedFiles | undefined)?.attachment ?? [];
  if (!files.length) throw new ApiError(400, "Choose at least one file to upload");
  if (existing.attachments.length + files.length > MAX_DOCS) {
    throw new ApiError(400, `At most ${MAX_DOCS} attachments per GRN`);
  }
  const uploaded = await Promise.all(files.map((f) => uploadBuffer(f, ATTACHMENT_FOLDER)));
  const grn = normalizeGrn({
    ...existing,
    attachments: [...existing.attachments, ...uploaded],
    updatedAt: new Date(),
  });
  try {
    await repo.replace(grn);
  } catch (err) {
    await removeFiles(uploaded);
    throw err;
  }
  res.json({
    success: true,
    message: uploaded.length > 1 ? `${uploaded.length} files attached` : "File attached",
    data: toApi(grn),
  });
}

/* ------------------------------------------------------------------ */
/* DELETE /api/grns/:id                                                */
/* ------------------------------------------------------------------ */
export async function deleteGrn(req: Request, res: Response): Promise<void> {
  const existing = await loadOr404(req);
  await repo.remove(existing.id);
  await removeFiles(existing.attachments);
  const poStatus = await syncPoStatus(existing.entity, existing.poNumber);
  res.json({
    success: true,
    message: `GRN ${existing.grnNumber} deleted${poStatus ? ` - PO ${existing.poNumber} is ${poStatus}` : ""}`,
  });
}

/* ------------------------------------------------------------------ */
/* GET /api/grns/:id/pdf                                               */
/* ------------------------------------------------------------------ */
export async function getGrnPdf(req: Request, res: Response): Promise<void> {
  const grn = await loadOr404(req);
  const pdf = await buildGrnPdf(toApi(grn));
  const safe = (grn.grnNumber || "grn").replace(/[^A-Za-z0-9._-]/g, "-");
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="GRN-${grn.entity}-${safe}.pdf"`);
  res.setHeader("Content-Length", String(pdf.length));
  res.send(pdf);
}
