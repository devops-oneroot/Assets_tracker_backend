import { randomUUID } from "crypto";
import { asDate } from "./Asset";

/**
 * One thing that happened to the stock of one item.
 *
 * The movement log is the truth: an item's `currentStock` is only ever the
 * running total of these, and every change to it is recorded here with who,
 * when and why. Nothing edits or deletes a movement - a mistake is corrected
 * by recording the correction, so the register can always be read back.
 *
 * Keyed on (entity, id) where the id leads with a timestamp, so one company's
 * movements come back newest-last in a single query without a sort.
 */

export const MOVEMENT_KINDS = ["receipt", "issue", "adjustment"] as const;
export type MovementKind = (typeof MOVEMENT_KINDS)[number];

/** Why stock was adjusted outside the normal receive/issue flow. */
export const ADJUSTMENT_REASONS = [
  "Damage",
  "Wastage",
  "Expiry",
  "Physical count correction",
  "Opening balance",
  "Return to vendor",
] as const;

export interface StockMovementRaw {
  entity: string;
  /** "<ISO timestamp>#<uuid>" - sortable, and unique even within a millisecond. */
  id: string;

  itemCode: string;
  /** Copied from the item so the log reads on its own if an item is renamed. */
  itemName: string;
  unit: string;

  kind: MovementKind;
  /**
   * Always positive. `kind` and, for an adjustment, the sign of `delta` say
   * which way the stock moved - see `signedQuantity`.
   */
  quantity: number;
  /** What the stock became after this movement, for reading the log back. */
  balanceAfter: number;
  date: Date | null;

  /* Receipt side */
  vendor: string;
  poNumber: string;
  invoiceNumber: string;
  rate: number;

  /* Issue side */
  department: string;
  issuedTo: string;
  purpose: string;

  /* Adjustment side */
  reason: string;
  /** -1 writes stock off, +1 adds it. Only meaningful for an adjustment. */
  direction: number;

  notes: string;
  recordedBy: string;
  createdAt: Date;
}

export const newMovementId = (): string =>
  `${new Date().toISOString()}#${randomUUID()}`;

const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function normalizeMovement(raw: Record<string, unknown>): StockMovementRaw {
  const kind = (MOVEMENT_KINDS as readonly string[]).includes(str(raw.kind))
    ? (str(raw.kind) as MovementKind)
    : "receipt";

  return {
    entity: str(raw.entity).toUpperCase(),
    id: str(raw.id) || newMovementId(),

    itemCode: str(raw.itemCode).trim(),
    itemName: str(raw.itemName),
    unit: str(raw.unit),

    kind,
    // Direction is carried by `kind`/`direction`, so the figure itself is
    // always the magnitude - a negative quantity here would double-negate.
    quantity: Math.abs(num(raw.quantity)),
    balanceAfter: num(raw.balanceAfter),
    date: asDate(raw.date),

    vendor: str(raw.vendor),
    poNumber: str(raw.poNumber),
    invoiceNumber: str(raw.invoiceNumber),
    rate: num(raw.rate),

    department: str(raw.department),
    issuedTo: str(raw.issuedTo),
    purpose: str(raw.purpose),

    reason: str(raw.reason),
    direction: num(raw.direction) < 0 ? -1 : 1,

    notes: str(raw.notes),
    recordedBy: str(raw.recordedBy),
    createdAt: asDate(raw.createdAt) ?? new Date(),
  };
}

/** How much this movement changes the stock on hand: positive in, negative out. */
export function signedQuantity(m: {
  kind: MovementKind;
  quantity: number;
  direction: number;
}): number {
  if (m.kind === "receipt") return m.quantity;
  if (m.kind === "issue") return -m.quantity;
  return m.direction < 0 ? -m.quantity : m.quantity;
}

export function toItem(m: StockMovementRaw): Record<string, unknown> {
  return JSON.parse(JSON.stringify(m)) as Record<string, unknown>;
}

export type StockMovementApi = StockMovementRaw & {
  _id: string;
  /** The signed figure, so the client does not have to re-derive the direction. */
  change: number;
  /** Receipt value, for costing a delivery. */
  amount: number;
};

export function toApi(m: StockMovementRaw): StockMovementApi {
  return {
    ...m,
    _id: m.id,
    change: signedQuantity(m),
    amount: Math.round(m.quantity * m.rate * 100) / 100,
  };
}
