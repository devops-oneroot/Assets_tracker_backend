import { randomUUID } from "crypto";
import { asDate, type StoredFileDoc } from "./Asset";
import { asFile } from "./Indent";

/**
 * A goods receipt note (GRN): what actually arrived against one purchase order,
 * on one delivery, and how much of it was accepted.
 *
 * Every line points back at the PO line it receives (`poItemId`), so the PO can
 * say how much of each line has come in across all its GRNs and move itself to
 * Partially Received / Received. The line also keeps its own copy of the item
 * name, unit, ordered quantity and rate, so a GRN still reads correctly if the
 * PO is later edited.
 *
 * Keyed on a single generated `id`. The GRN number ("001/2026-27") is an
 * attribute, numbered per company per financial year like PO numbers.
 */

export interface GrnItemDoc {
  /** The `_id` of the PO line this receives. */
  poItemId: string;
  /** The PO line's printed S.No, e.g. "3" or "2a". */
  label: string;
  name: string;
  description: string;
  hsnCode: string;
  unit: string;
  /** The PO line's quantity when this GRN was saved. */
  orderedQty: number;
  /** The PO line's unit rate, used to value what was accepted. */
  price: number;
  /** Everything that turned up on this delivery. */
  receivedQty: number;
  /** Turned away: damaged, wrong spec, short shelf life... */
  rejectedQty: number;
  /** receivedQty - rejectedQty: what is actually taken in. */
  acceptedQty: number;
  /** acceptedQty x price. */
  acceptedValue: number;
  /** Why something was rejected, or any note on this line. */
  remarks: string;
}

export interface GoodsReceiptRaw {
  id: string;
  /** "001/2026-27" - per company, restarting each April. */
  grnNumber: string;
  entity: string;
  /** The PO received against. Its id is `${entity}~${poNumber}`. */
  poNumber: string;
  poDate: Date | null;
  /** Date the goods arrived. */
  date: Date | null;

  supplierName: string;
  supplierGst: string;
  vendorCode: string;

  /** The supplier's invoice / bill that came with the goods. */
  invoiceNumber: string;
  invoiceDate: Date | null;
  /** Delivery challan / DC number. */
  challanNumber: string;
  vehicleNumber: string;

  receivedBy: string;
  inspectedBy: string;

  items: GrnItemDoc[];
  notes: string;
  /** Delivery challan, invoice, photos of the goods, the signed GRN. */
  attachments: StoredFileDoc[];

  createdAt: Date;
  updatedAt: Date;
}

export const newGrnId = (): string => randomUUID();

const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const round2 = (n: number): number => Math.round(n * 100) / 100;

function asItem(value: unknown): GrnItemDoc | null {
  if (!value || typeof value !== "object") return null;
  const r = value as Record<string, unknown>;
  const poItemId = str(r.poItemId).trim();
  if (!poItemId) return null;

  const receivedQty = round3(Math.max(0, num(r.receivedQty)));
  const rejectedQty = round3(Math.min(receivedQty, Math.max(0, num(r.rejectedQty))));
  const acceptedQty = round3(receivedQty - rejectedQty);
  const price = num(r.price);

  return {
    poItemId,
    label: str(r.label),
    name: str(r.name),
    description: str(r.description),
    hsnCode: str(r.hsnCode),
    unit: str(r.unit),
    orderedQty: num(r.orderedQty),
    price,
    receivedQty,
    rejectedQty,
    acceptedQty,
    acceptedValue: round2(acceptedQty * price),
    remarks: str(r.remarks),
  };
}

export function normalizeGrn(raw: Record<string, unknown>): GoodsReceiptRaw {
  return {
    id: str(raw.id),
    grnNumber: str(raw.grnNumber).trim(),
    entity: str(raw.entity).toUpperCase(),
    poNumber: str(raw.poNumber).trim(),
    poDate: asDate(raw.poDate),
    date: asDate(raw.date),

    supplierName: str(raw.supplierName),
    supplierGst: str(raw.supplierGst).toUpperCase(),
    vendorCode: str(raw.vendorCode),

    invoiceNumber: str(raw.invoiceNumber),
    invoiceDate: asDate(raw.invoiceDate),
    challanNumber: str(raw.challanNumber),
    vehicleNumber: str(raw.vehicleNumber).toUpperCase(),

    receivedBy: str(raw.receivedBy),
    inspectedBy: str(raw.inspectedBy),

    items: Array.isArray(raw.items)
      ? raw.items.map(asItem).filter((i): i is GrnItemDoc => !!i)
      : [],
    notes: str(raw.notes),
    attachments: Array.isArray(raw.attachments)
      ? raw.attachments.map(asFile).filter((f): f is StoredFileDoc => !!f)
      : [],

    createdAt: asDate(raw.createdAt) ?? new Date(),
    updatedAt: asDate(raw.updatedAt) ?? new Date(),
  };
}

export function toItem(g: GoodsReceiptRaw): Record<string, unknown> {
  return JSON.parse(JSON.stringify(g)) as Record<string, unknown>;
}

export interface GrnTotals {
  lineCount: number;
  receivedQty: number;
  rejectedQty: number;
  acceptedQty: number;
  acceptedValue: number;
}

export function grnTotals(g: GoodsReceiptRaw): GrnTotals {
  const sum = (pick: (i: GrnItemDoc) => number) => g.items.reduce((s, i) => s + pick(i), 0);
  return {
    lineCount: g.items.length,
    receivedQty: round3(sum((i) => i.receivedQty)),
    rejectedQty: round3(sum((i) => i.rejectedQty)),
    acceptedQty: round3(sum((i) => i.acceptedQty)),
    acceptedValue: round2(sum((i) => i.acceptedValue)),
  };
}

export type GoodsReceiptApi = GoodsReceiptRaw & {
  _id: string;
  /** The PO's own id, for linking: "GCC~049/2025-26". */
  poId: string;
  totals: GrnTotals;
};

export function toApi(g: GoodsReceiptRaw): GoodsReceiptApi {
  return { ...g, _id: g.id, poId: `${g.entity}~${g.poNumber}`, totals: grnTotals(g) };
}
