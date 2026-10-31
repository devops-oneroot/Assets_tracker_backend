import { randomUUID } from "crypto";
import { asDate } from "./Asset";

/**
 * One line in the store's stock register.
 *
 * Keyed on (entity, itemCode) like the asset register and the purchase
 * register: each company runs its own store, so GCC's "RICE-01" and ENP's are
 * different shelves in different buildings.
 *
 * `currentStock` is held here rather than summed from the movement history on
 * every read. A store page lists hundreds of items, and totalling each one's
 * movements to draw a list would read the whole movement table every time.
 * It is only ever changed by an atomic increment alongside the movement that
 * caused it, so two people receiving stock at once cannot overwrite each
 * other's arithmetic.
 */

/** Where a resort keeps stock. Free text underneath - these are suggestions. */
export const STORE_LOCATIONS = [
  "Main Store",
  "Kitchen Store",
  "Housekeeping Store",
  "Bar Store",
  "Maintenance Store",
] as const;

/** The departments that draw stock. Also free text; these just seed the picker. */
export const STORE_DEPARTMENTS = [
  "Kitchen",
  "F&B Service",
  "Housekeeping",
  "Front Office",
  "Maintenance",
  "Laundry",
  "Spa",
  "Gardening",
  "Administration",
] as const;

export interface StoreItemRaw {
  /** Company that owns this store line - the DynamoDB partition key. */
  entity: string;
  /** Short code, unique within the company - the sort key. */
  itemCode: string;

  name: string;
  category: string;
  unit: string;
  location: string;
  hsnCode: string;

  /** On hand right now, in `unit`. Moved only by recording a movement. */
  currentStock: number;
  /** Below this, the item shows as needing reorder. */
  reorderLevel: number;
  /** What a unit last cost, used to value the stock on hand. */
  rate: number;

  /** Who it is usually bought from - a name from the vendor master. */
  preferredVendor: string;
  notes: string;
  /** Discontinued lines stay for their history but drop out of the day-to-day list. */
  active: boolean;

  createdAt: Date;
  updatedAt: Date;
}

export const newStoreId = (): string => randomUUID();

const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function normalizeStoreItem(raw: Record<string, unknown>): StoreItemRaw {
  return {
    entity: str(raw.entity).toUpperCase(),
    itemCode: str(raw.itemCode).trim(),

    name: str(raw.name),
    category: str(raw.category),
    unit: str(raw.unit) || "NOS",
    location: str(raw.location),
    hsnCode: str(raw.hsnCode),

    currentStock: num(raw.currentStock),
    reorderLevel: num(raw.reorderLevel),
    rate: num(raw.rate),

    preferredVendor: str(raw.preferredVendor),
    notes: str(raw.notes),
    active: raw.active === undefined ? true : raw.active !== false,

    createdAt: asDate(raw.createdAt) ?? new Date(),
    updatedAt: asDate(raw.updatedAt) ?? new Date(),
  };
}

/** Everything the search box looks at, lowercased into one attribute. */
function searchText(i: StoreItemRaw): string {
  return [i.itemCode, i.name, i.category, i.location, i.preferredVendor, i.hsnCode]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

export function toItem(i: StoreItemRaw): Record<string, unknown> {
  const item = JSON.parse(JSON.stringify(i)) as Record<string, unknown>;
  item.searchText = searchText(i);
  return item;
}

export interface StoreItemComputed {
  /** What the stock on hand is worth, at the last known rate. */
  stockValue: number;
  /** At or below the reorder level, and the level is actually set. */
  needsReorder: boolean;
  outOfStock: boolean;
}

export function computeStoreItem(i: StoreItemRaw): StoreItemComputed {
  return {
    stockValue: Math.round(i.currentStock * i.rate * 100) / 100,
    needsReorder: i.reorderLevel > 0 && i.currentStock <= i.reorderLevel,
    outOfStock: i.currentStock <= 0,
  };
}

export type StoreItemApi = StoreItemRaw & { _id: string; id: string } & StoreItemComputed;

/** "GCC~RICE-01" - the id the dashboard uses in a URL. */
export const makeStoreId = (entity: string, itemCode: string): string =>
  `${entity}~${itemCode}`;

export function parseStoreId(id: string): { entity: string; itemCode: string } {
  const at = id.indexOf("~");
  if (at === -1) return { entity: "", itemCode: id.trim() };
  return {
    entity: id.slice(0, at).trim().toUpperCase(),
    itemCode: id.slice(at + 1).trim(),
  };
}

export function toApi(i: StoreItemRaw): StoreItemApi {
  const id = makeStoreId(i.entity, i.itemCode);
  return { ...i, _id: id, id, ...computeStoreItem(i) };
}
