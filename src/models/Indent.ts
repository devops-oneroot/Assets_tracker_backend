import { randomUUID } from "crypto";
import { asDate, type StoredFileDoc } from "./Asset";

/**
 * One indent: a request for (or record of) everyday items - bulbs, a box of
 * cups, a tin of paint - raised by a department, priced, approved and bought.
 *
 * Follows the purchase order's flow: numbered document, a list of item rows,
 * status, printable PDF, and attachments for the signed copy and bills.
 *
 * Keyed on a single generated `id`. The indent number is an attribute, numbered
 * per company per financial year like PO numbers; lists are a full Scan filtered
 * in Node, which is simple and fast enough at a few thousand indents a year.
 */

export const INDENT_STATUSES = ["Draft", "Approved", "Purchased", "Cancelled"] as const;
export type IndentStatus = (typeof INDENT_STATUSES)[number];

/** One row on the indent. */
export interface IndentItem {
  name: string;
  quantity: number;
  unitPrice: number;
  /** quantity x unitPrice. */
  amount: number;
}

export interface IndentRaw {
  id: string;
  /** "001/2026-27" - per company, restarting each April. */
  indentNumber: string;
  /** Which company it is for - ENP or GCC. */
  entity: string;
  date: Date | null;
  status: IndentStatus;

  department: string;
  requestedBy: string;
  /** Who signs off the indent. The form starts with "Bharath". */
  approvedBy: string;

  items: IndentItem[];
  /** Sum of the item amounts, stored so totals never re-derive it differently. */
  amount: number;

  notes: string;
  /** A picture of the item(s) - shown as the thumbnail and on the PDF. */
  photo: StoredFileDoc | null;
  /** Everything else: the signed indent, bills, quotations. */
  attachments: StoredFileDoc[];

  createdAt: Date;
  updatedAt: Date;
}

export const newIndentId = (): string => randomUUID();

const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number): number => Math.round(n * 100) / 100;

export function asFile(value: unknown): StoredFileDoc | null {
  if (!value || typeof value !== "object") return null;
  const f = value as Record<string, unknown>;
  if (!f.url) return null;
  return {
    url: str(f.url),
    publicId: str(f.publicId),
    fileName: str(f.fileName),
    format: str(f.format),
    bytes: num(f.bytes),
    resourceType: str(f.resourceType) || "image",
    uploadedAt: asDate(f.uploadedAt),
  };
}

function asItem(value: unknown): IndentItem | null {
  if (!value || typeof value !== "object") return null;
  const r = value as Record<string, unknown>;
  const name = str(r.name).trim();
  if (!name) return null;
  const quantity = num(r.quantity);
  const unitPrice = num(r.unitPrice);
  return { name, quantity, unitPrice, amount: round2(quantity * unitPrice) };
}

/**
 * The item rows. Indents saved before rows existed carried one item in
 * top-level itemName/quantity/unitPrice; those read back as a single row, and
 * the next save stores them in the new shape - no migration needed.
 */
function itemsFrom(raw: Record<string, unknown>): IndentItem[] {
  if (Array.isArray(raw.items)) {
    return raw.items.map(asItem).filter((i): i is IndentItem => !!i);
  }
  const legacy = asItem({ name: raw.itemName, quantity: raw.quantity, unitPrice: raw.unitPrice });
  return legacy ? [legacy] : [];
}

export function normalizeIndent(raw: Record<string, unknown>): IndentRaw {
  const items = itemsFrom(raw);
  const status = (INDENT_STATUSES as readonly string[]).includes(str(raw.status))
    ? (str(raw.status) as IndentStatus)
    : "Draft";

  return {
    id: str(raw.id),
    indentNumber: str(raw.indentNumber).trim(),
    entity: str(raw.entity).toUpperCase(),
    date: asDate(raw.date),
    status,

    department: str(raw.department),
    requestedBy: str(raw.requestedBy),
    approvedBy: str(raw.approvedBy).trim(),

    items,
    amount: round2(items.reduce((sum, i) => sum + i.amount, 0)),

    notes: str(raw.notes),
    photo: asFile(raw.photo),
    attachments: Array.isArray(raw.attachments)
      ? raw.attachments.map(asFile).filter((f): f is StoredFileDoc => !!f)
      : [],

    createdAt: asDate(raw.createdAt) ?? new Date(),
    updatedAt: asDate(raw.updatedAt) ?? new Date(),
  };
}

export function toItem(p: IndentRaw): Record<string, unknown> {
  return JSON.parse(JSON.stringify(p)) as Record<string, unknown>;
}

export type IndentApi = IndentRaw & { _id: string };

export function toApi(p: IndentRaw): IndentApi {
  return { ...p, _id: p.id };
}
