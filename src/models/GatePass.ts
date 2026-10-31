import { randomUUID } from "crypto";
import { asDate } from "./Asset";

/**
 * A gate pass: the record of something physically crossing the property line.
 *
 * Outward for anything leaving - a chiller going out for repair, empties back
 * to the vendor, scrap being sold - and inward for anything arriving. Keyed on
 * (entity, passNumber) like the other registers, so each company runs its own
 * gate book.
 *
 * The point of the returnable flag is the question security actually gets
 * asked: what is still outside? A returnable pass stays open until the
 * quantities on it have come back, so "still out" and "overdue" are just reads
 * of the register rather than someone's memory.
 */

export const GATE_PASS_DIRECTIONS = ["outward", "inward"] as const;
export type GatePassDirection = (typeof GATE_PASS_DIRECTIONS)[number];

/** Why something is crossing the gate. Free text underneath; these seed the picker. */
export const GATE_PASS_PURPOSES = [
  "For service / repair",
  "Return to vendor",
  "Transfer to another site",
  "Scrap / sale",
  "Delivery",
  "Returned after service",
  "Other",
] as const;

/** Where a line on the pass came from, so an asset or stock line can point back. */
export const GATE_PASS_SOURCES = ["asset", "store", "other"] as const;
export type GatePassSource = (typeof GATE_PASS_SOURCES)[number];

export interface GatePassItemDoc {
  _id: string;
  /** "asset" and "store" carry a code; "other" is free text that isn't tracked elsewhere. */
  source: GatePassSource;
  /** Asset FA code or store item code. Empty when the source is "other". */
  refCode: string;
  name: string;
  quantity: number;
  unit: string;
  /** How much of this line has come back. Only meaningful on a returnable outward pass. */
  returnedQuantity: number;
  remarks: string;
}

/**
 * What has happened to the pass, oldest first.
 *
 * The register answers "where is it" on its own, but the question that follows
 * is always "and when did it go, and when did it come back" - so every issue
 * and every return is appended here rather than being inferred from a single
 * returnedOn date that a partial return cannot express.
 */
export const GATE_PASS_EVENT_KINDS = ["issued", "returned", "closed", "edited"] as const;
export type GatePassEventKind = (typeof GATE_PASS_EVENT_KINDS)[number];

export interface GatePassEventLine {
  refCode: string;
  name: string;
  quantity: number;
  unit: string;
}

export interface GatePassEventDoc {
  _id: string;
  kind: GatePassEventKind;
  at: Date | null;
  /** One line in plain words, e.g. "Returned 2 of 5". */
  note: string;
  /** Whoever recorded it, when a name was captured. */
  by: string;
  /** What moved on this event, so a partial return reads line by line. */
  lines: GatePassEventLine[];
}

export interface GatePassRaw {
  entity: string;
  passNumber: string;

  direction: GatePassDirection;
  passDate: Date | null;
  purpose: string;

  /** Who it is going to, or coming from. */
  partyName: string;
  partyAddress: string;
  contactPerson: string;
  phone: string;

  vehicleNumber: string;
  driverName: string;

  /** Expected back. An outward pass that is not returnable is closed on issue. */
  returnable: boolean;
  expectedReturnDate: Date | null;
  /** Set when the last outstanding quantity comes back. */
  returnedOn: Date | null;
  /** The inward pass that closed this one, if the return was recorded as its own pass. */
  closedByPassNumber: string;

  items: GatePassItemDoc[];

  /** Append-only trail of issue and return events. Older passes have none. */
  events: GatePassEventDoc[];

  issuedBy: string;
  approvedBy: string;
  securityCheckedBy: string;
  notes: string;

  createdAt: Date;
  updatedAt: Date;
}

export const newGatePassItemId = (): string => randomUUID();

const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

function asArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? (value.filter((v) => v && typeof v === "object") as Record<string, unknown>[])
    : [];
}

export function normalizeGatePass(raw: Record<string, unknown>): GatePassRaw {
  const direction = (GATE_PASS_DIRECTIONS as readonly string[]).includes(str(raw.direction))
    ? (str(raw.direction) as GatePassDirection)
    : "outward";

  return {
    entity: str(raw.entity).toUpperCase(),
    passNumber: str(raw.passNumber).trim(),

    direction,
    passDate: asDate(raw.passDate),
    purpose: str(raw.purpose),

    partyName: str(raw.partyName),
    partyAddress: str(raw.partyAddress),
    contactPerson: str(raw.contactPerson),
    phone: str(raw.phone),

    vehicleNumber: str(raw.vehicleNumber).toUpperCase(),
    driverName: str(raw.driverName),

    // Only an outward pass can be returnable - nothing that has arrived is
    // owed back out again.
    returnable: direction === "outward" && raw.returnable === true,
    expectedReturnDate: asDate(raw.expectedReturnDate),
    returnedOn: asDate(raw.returnedOn),
    closedByPassNumber: str(raw.closedByPassNumber),

    items: asArray(raw.items).map((i) => ({
      _id: str(i._id) || newGatePassItemId(),
      source: (GATE_PASS_SOURCES as readonly string[]).includes(str(i.source))
        ? (str(i.source) as GatePassSource)
        : "other",
      refCode: str(i.refCode).toUpperCase(),
      name: str(i.name),
      quantity: Math.abs(num(i.quantity)),
      unit: str(i.unit),
      returnedQuantity: Math.abs(num(i.returnedQuantity)),
      remarks: str(i.remarks),
    })),

    events: asArray(raw.events).map((e) => ({
      _id: str(e._id) || newGatePassItemId(),
      kind: (GATE_PASS_EVENT_KINDS as readonly string[]).includes(str(e.kind))
        ? (str(e.kind) as GatePassEventKind)
        : "edited",
      at: asDate(e.at),
      note: str(e.note),
      by: str(e.by),
      lines: asArray(e.lines).map((l) => ({
        refCode: str(l.refCode),
        name: str(l.name),
        quantity: num(l.quantity),
        unit: str(l.unit),
      })),
    })),

    issuedBy: str(raw.issuedBy),
    approvedBy: str(raw.approvedBy),
    securityCheckedBy: str(raw.securityCheckedBy),
    notes: str(raw.notes),

    createdAt: asDate(raw.createdAt) ?? new Date(),
    updatedAt: asDate(raw.updatedAt) ?? new Date(),
  };
}

export interface GatePassComputed {
  /** Still owed back, summed across the lines. */
  pendingQuantity: number;
  /** A returnable outward pass with nothing left to come back. */
  fullyReturned: boolean;
  /** Returnable, still owed, and past the date it was due. */
  overdue: boolean;
  /** What the register shows at a glance. */
  status: "Open" | "Partly returned" | "Returned" | "Overdue" | "Closed";
  itemCount: number;
  totalQuantity: number;
}

export function computeGatePass(p: GatePassRaw): GatePassComputed {
  const totalQuantity = p.items.reduce((s, i) => s + i.quantity, 0);
  const returned = p.items.reduce((s, i) => s + Math.min(i.returnedQuantity, i.quantity), 0);
  const pendingQuantity = Math.round((totalQuantity - returned) * 1000) / 1000;

  const fullyReturned = p.returnable && pendingQuantity <= 0 && totalQuantity > 0;

  const due = p.expectedReturnDate ? new Date(p.expectedReturnDate) : null;
  const overdue =
    p.returnable && pendingQuantity > 0 && !!due && due.getTime() < Date.now();

  // A pass that was never returnable has nothing outstanding by definition -
  // it is simply closed the moment it is issued.
  const status: GatePassComputed["status"] = !p.returnable
    ? "Closed"
    : fullyReturned
      ? "Returned"
      : overdue
        ? "Overdue"
        : returned > 0
          ? "Partly returned"
          : "Open";

  return {
    pendingQuantity,
    fullyReturned,
    overdue,
    status,
    itemCount: p.items.length,
    totalQuantity,
  };
}

/**
 * The trail to show on screen, oldest first.
 *
 * Passes written before the trail existed carry no events, so the little that
 * is known - the day it was issued, and the day it was closed - is rebuilt
 * from the dates on the pass itself. Nothing is invented: a pass with neither
 * simply has no history to show.
 */
export function buildHistory(p: GatePassRaw): GatePassEventDoc[] {
  const sorted = [...p.events].sort((a, b) => {
    const at = a.at ? new Date(a.at).getTime() : 0;
    const bt = b.at ? new Date(b.at).getTime() : 0;
    return at - bt;
  });
  if (sorted.length) return sorted;

  const rebuilt: GatePassEventDoc[] = [];
  const issuedAt = p.passDate ?? p.createdAt;
  if (issuedAt) {
    rebuilt.push({
      _id: `${p.passNumber}-issued`,
      kind: "issued",
      at: issuedAt,
      note:
        p.direction === "outward"
          ? `Pass issued to ${p.partyName || "—"}`
          : `Pass received from ${p.partyName || "—"}`,
      by: p.issuedBy,
      lines: [],
    });
  }
  if (p.returnedOn) {
    rebuilt.push({
      _id: `${p.passNumber}-closed`,
      kind: "closed",
      at: p.returnedOn,
      note: p.closedByPassNumber
        ? `Everything came back · closed by ${p.closedByPassNumber}`
        : "Everything came back",
      by: "",
      lines: [],
    });
  }
  return rebuilt;
}

function searchText(p: GatePassRaw): string {
  return [
    p.passNumber,
    p.partyName,
    p.contactPerson,
    p.vehicleNumber,
    p.driverName,
    p.purpose,
    ...p.items.map((i) => `${i.refCode} ${i.name}`),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

export function toItem(p: GatePassRaw): Record<string, unknown> {
  const item = JSON.parse(JSON.stringify(p)) as Record<string, unknown>;
  item.searchText = searchText(p);
  return item;
}

export const makeGatePassId = (entity: string, passNumber: string): string =>
  `${entity}~${passNumber}`;

export function parseGatePassId(id: string): { entity: string; passNumber: string } {
  const at = id.indexOf("~");
  if (at === -1) return { entity: "", passNumber: id.trim() };
  return {
    entity: id.slice(0, at).trim().toUpperCase(),
    passNumber: id.slice(at + 1).trim(),
  };
}

export type GatePassApi = GatePassRaw & { _id: string; id: string; history: GatePassEventDoc[] } & GatePassComputed;

export function toApi(p: GatePassRaw): GatePassApi {
  const id = makeGatePassId(p.entity, p.passNumber);
  return { ...p, _id: id, id, history: buildHistory(p), ...computeGatePass(p) };
}
