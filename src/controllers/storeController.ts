import type { Request, Response } from "express";
import {
  makeStoreId,
  normalizeStoreItem,
  parseStoreId,
  toApi,
  type StoreItemRaw,
} from "../models/StoreItem";
import {
  MOVEMENT_KINDS,
  newMovementId,
  normalizeMovement,
  signedQuantity,
  toApi as movementToApi,
  type MovementKind,
} from "../models/StockMovement";
import { ENTITIES } from "../models/Asset";
import * as repo from "../repositories/storeRepository";
import { ApiError } from "../middleware/errorHandler";

const trim = (value: unknown): string => String(value ?? "").trim();
const toNumber = (value: unknown, fallback = 0): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};
const toDate = (value: unknown): Date | null => {
  if (!value) return null;
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d;
};

function idParam(req: Request): string {
  const raw = String(req.params.id ?? "");
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

async function loadOr404(req: Request): Promise<StoreItemRaw> {
  const key = parseStoreId(idParam(req));
  const item = key.entity ? await repo.getItem(key) : null;
  if (!item) throw new ApiError(404, "Stock item not found");
  return item;
}

function buildPayload(body: Record<string, unknown>) {
  const entity = (ENTITIES as readonly string[]).includes(trim(body.entity).toUpperCase())
    ? trim(body.entity).toUpperCase()
    : "";

  return {
    entity,
    itemCode: trim(body.itemCode).toUpperCase(),
    name: trim(body.name),
    category: trim(body.category),
    unit: trim(body.unit) || "NOS",
    location: trim(body.location),
    hsnCode: trim(body.hsnCode),
    reorderLevel: toNumber(body.reorderLevel),
    rate: toNumber(body.rate),
    preferredVendor: trim(body.preferredVendor),
    notes: trim(body.notes),
    active: body.active === undefined ? true : trim(body.active) !== "false",
  };
}

function assertRequired(payload: { entity: string; itemCode: string; name: string }): void {
  if (!payload.entity) throw new ApiError(400, "Entity is required (ENP or GCC)");
  if (!payload.itemCode) throw new ApiError(400, "Item code is required");
  if (!payload.name) throw new ApiError(400, "Item name is required");
}

/* ------------------------------------------------------------------ */
/* GET /api/store/items                                                */
/* ------------------------------------------------------------------ */
export async function listStoreItems(req: Request, res: Response): Promise<void> {
  const query = req.query as Record<string, string | undefined>;
  const entity = trim(query.entity).toUpperCase();
  const search = trim(query.search).toLowerCase();
  const category = trim(query.category);
  const location = trim(query.location);

  let items = await repo.getAllItems(entity || undefined);

  // Filtered in Node: the register is a few hundred lines, and "below reorder"
  // is a comparison between two attributes that DynamoDB cannot express here.
  if (search) {
    items = items.filter((i) =>
      [i.itemCode, i.name, i.category, i.location, i.preferredVendor]
        .join(" ")
        .toLowerCase()
        .includes(search)
    );
  }
  if (category) items = items.filter((i) => i.category === category);
  if (location) items = items.filter((i) => i.location === location);
  if (trim(query.lowStock) === "true") {
    items = items.filter((i) => i.reorderLevel > 0 && i.currentStock <= i.reorderLevel);
  }
  if (trim(query.active) !== "all") {
    items = items.filter((i) => i.active);
  }

  items.sort((a, b) => a.name.localeCompare(b.name));

  res.json({ success: true, data: items.map(toApi) });
}

/* ------------------------------------------------------------------ */
/* GET /api/store/meta/summary                                         */
/* ------------------------------------------------------------------ */

/** The numbers a store manager opens the morning with. */
export async function getStoreSummary(req: Request, res: Response): Promise<void> {
  const entity = trim((req.query as Record<string, string | undefined>).entity).toUpperCase();
  const items = (await repo.getAllItems(entity || undefined)).filter((i) => i.active);

  const lowStock = items.filter((i) => i.reorderLevel > 0 && i.currentStock <= i.reorderLevel);

  res.json({
    success: true,
    data: {
      itemCount: items.length,
      stockValue:
        Math.round(items.reduce((sum, i) => sum + i.currentStock * i.rate, 0) * 100) / 100,
      lowStockCount: lowStock.length,
      outOfStockCount: items.filter((i) => i.currentStock <= 0).length,
      lowStock: lowStock
        .sort((a, b) => a.currentStock - b.currentStock)
        .slice(0, 10)
        .map(toApi),
    },
  });
}

/* ------------------------------------------------------------------ */
/* GET /api/store/meta/options                                         */
/* ------------------------------------------------------------------ */
export async function getStoreOptions(_req: Request, res: Response): Promise<void> {
  const items = await repo.getAllItems();
  const distinct = (pick: (i: StoreItemRaw) => string) =>
    Array.from(new Set(items.map(pick).map((v) => v.trim()).filter(Boolean))).sort((a, b) =>
      a.localeCompare(b)
    );

  res.json({
    success: true,
    data: {
      categories: distinct((i) => i.category),
      locations: distinct((i) => i.location),
      units: distinct((i) => i.unit),
      vendors: distinct((i) => i.preferredVendor),
    },
  });
}

/* ------------------------------------------------------------------ */
/* GET /api/store/meta/next-code                                       */
/* ------------------------------------------------------------------ */

/** Suggests the next item code for a company, continuing whatever series it uses. */
export async function getNextItemCode(req: Request, res: Response): Promise<void> {
  const entity = trim((req.query as Record<string, string | undefined>).entity).toUpperCase();
  if (!(ENTITIES as readonly string[]).includes(entity)) {
    throw new ApiError(400, "Pick the company first (ENP or GCC)");
  }

  const items = await repo.getAllItems(entity);
  const parsed = items
    .map((i) => /^(.*?)(\d+)\s*$/.exec(i.itemCode.trim()))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ prefix: m[1]!, number: Number(m[2]), width: m[2]!.length }));

  if (!parsed.length) {
    res.json({ success: true, data: { itemCode: "ITM0001", entity } });
    return;
  }

  const top = parsed.reduce((a, b) => (b.number > a.number ? b : a));
  res.json({
    success: true,
    data: {
      itemCode: `${top.prefix}${String(top.number + 1).padStart(top.width, "0")}`,
      entity,
    },
  });
}

/* ------------------------------------------------------------------ */
/* GET /api/store/items/:id                                            */
/* ------------------------------------------------------------------ */
export async function getStoreItem(req: Request, res: Response): Promise<void> {
  const item = await loadOr404(req);
  const movements = await repo.getMovements(item.entity, item.itemCode);

  res.json({
    success: true,
    data: {
      ...toApi(item),
      // Newest first: the last thing that happened is what a store manager
      // opening an item wants to see.
      movements: movements.reverse().map(movementToApi),
    },
  });
}

/* ------------------------------------------------------------------ */
/* POST /api/store/items                                               */
/* ------------------------------------------------------------------ */
export async function createStoreItem(req: Request, res: Response): Promise<void> {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const payload = buildPayload(body);
  assertRequired(payload);

  const openingStock = toNumber(body.openingStock);
  const now = new Date();
  const item = normalizeStoreItem({ ...payload, currentStock: 0, createdAt: now, updatedAt: now });

  await repo.createItem(item);

  // An opening balance is recorded as a movement like any other, so the
  // register's history starts where the stock did rather than out of nowhere.
  if (openingStock !== 0) {
    await recordMovement(item, {
      kind: "adjustment",
      quantity: Math.abs(openingStock),
      direction: openingStock < 0 ? -1 : 1,
      reason: "Opening balance",
      date: now,
      rate: item.rate,
    });
    const fresh = await repo.getItem({ entity: item.entity, itemCode: item.itemCode });
    res.status(201).json({ success: true, message: "Item added", data: toApi(fresh ?? item) });
    return;
  }

  res.status(201).json({ success: true, message: "Item added", data: toApi(item) });
}

/* ------------------------------------------------------------------ */
/* PUT /api/store/items/:id                                            */
/* ------------------------------------------------------------------ */
export async function updateStoreItem(req: Request, res: Response): Promise<void> {
  const existing = await loadOr404(req);
  const payload = buildPayload((req.body ?? {}) as Record<string, unknown>);
  assertRequired(payload);

  if (payload.itemCode !== existing.itemCode || payload.entity !== existing.entity) {
    throw new ApiError(
      400,
      "The item code and company cannot be changed - the movement history is filed under them"
    );
  }

  const item = normalizeStoreItem({
    ...payload,
    // Stock only ever moves by recording a movement, never by editing the
    // item, so whatever is on hand is carried straight through.
    currentStock: existing.currentStock,
    createdAt: existing.createdAt,
    updatedAt: new Date(),
  });

  await repo.replaceItem(item);
  res.json({ success: true, message: "Item updated", data: toApi(item) });
}

/* ------------------------------------------------------------------ */
/* DELETE /api/store/items/:id                                         */
/* ------------------------------------------------------------------ */
export async function deleteStoreItem(req: Request, res: Response): Promise<void> {
  const existing = await loadOr404(req);

  if (existing.currentStock !== 0) {
    throw new ApiError(
      409,
      `${existing.name} still has ${existing.currentStock} ${existing.unit} on hand. Issue or write it off first, or mark the item inactive instead.`
    );
  }

  await repo.removeItem({ entity: existing.entity, itemCode: existing.itemCode });
  res.json({ success: true, message: `${existing.name} removed from the store` });
}

/* ------------------------------------------------------------------ */
/* Movements                                                           */
/* ------------------------------------------------------------------ */

interface MovementInput {
  kind: MovementKind;
  quantity: number;
  direction?: number;
  date?: Date | null;
  rate?: number;
  vendor?: string;
  poNumber?: string;
  invoiceNumber?: string;
  department?: string;
  issuedTo?: string;
  purpose?: string;
  reason?: string;
  notes?: string;
  recordedBy?: string;
}

/**
 * Moves the stock and writes the log entry for it.
 *
 * The stock is moved first, by atomic increment, and the balance it returns
 * is what gets written onto the movement - so the log always shows the real
 * running balance even if two movements land at once.
 */
async function recordMovement(item: StoreItemRaw, input: MovementInput) {
  const delta = signedQuantity({
    kind: input.kind,
    quantity: input.quantity,
    direction: input.direction ?? 1,
  });

  const balanceAfter = await repo.adjustStock(
    { entity: item.entity, itemCode: item.itemCode },
    delta,
    input.kind === "receipt" ? input.rate : undefined
  );

  const movement = normalizeMovement({
    entity: item.entity,
    id: newMovementId(),
    itemCode: item.itemCode,
    itemName: item.name,
    unit: item.unit,
    kind: input.kind,
    quantity: input.quantity,
    balanceAfter,
    date: input.date ?? new Date(),
    vendor: input.vendor ?? "",
    poNumber: input.poNumber ?? "",
    invoiceNumber: input.invoiceNumber ?? "",
    rate: input.rate ?? 0,
    department: input.department ?? "",
    issuedTo: input.issuedTo ?? "",
    purpose: input.purpose ?? "",
    reason: input.reason ?? "",
    direction: input.direction ?? 1,
    notes: input.notes ?? "",
    recordedBy: input.recordedBy ?? "",
    createdAt: new Date(),
  });

  await repo.addMovement(movement);
  return movement;
}

/* POST /api/store/items/:id/movements */
export async function addStockMovement(req: Request, res: Response): Promise<void> {
  const item = await loadOr404(req);
  const body = (req.body ?? {}) as Record<string, unknown>;

  const kind = trim(body.kind) as MovementKind;
  if (!(MOVEMENT_KINDS as readonly string[]).includes(kind)) {
    throw new ApiError(400, "Movement must be a receipt, an issue or an adjustment");
  }

  const quantity = Math.abs(toNumber(body.quantity));
  if (quantity <= 0) throw new ApiError(400, "Enter how much is moving");

  const direction = kind === "adjustment" && toNumber(body.direction, 1) < 0 ? -1 : 1;

  // Issuing more than is on hand means the register is already wrong; better
  // to stop and have it counted than to record a negative balance.
  if (kind === "issue" && quantity > item.currentStock) {
    throw new ApiError(
      409,
      `Only ${item.currentStock} ${item.unit} of ${item.name} on hand - cannot issue ${quantity}.`
    );
  }
  if (kind === "adjustment" && direction < 0 && quantity > item.currentStock) {
    throw new ApiError(
      409,
      `Only ${item.currentStock} ${item.unit} of ${item.name} on hand - cannot write off ${quantity}.`
    );
  }

  const movement = await recordMovement(item, {
    kind,
    quantity,
    direction,
    date: toDate(body.date),
    rate: toNumber(body.rate),
    vendor: trim(body.vendor),
    poNumber: trim(body.poNumber),
    invoiceNumber: trim(body.invoiceNumber),
    department: trim(body.department),
    issuedTo: trim(body.issuedTo),
    purpose: trim(body.purpose),
    reason: trim(body.reason),
    notes: trim(body.notes),
    recordedBy: trim(body.recordedBy),
  });

  const fresh = await repo.getItem({ entity: item.entity, itemCode: item.itemCode });

  res.status(201).json({
    success: true,
    message:
      kind === "receipt" ? "Stock received" : kind === "issue" ? "Stock issued" : "Stock adjusted",
    data: { item: toApi(fresh ?? item), movement: movementToApi(movement) },
  });
}

/* GET /api/store/movements */
export async function listStockMovements(req: Request, res: Response): Promise<void> {
  const query = req.query as Record<string, string | undefined>;
  const entity = trim(query.entity).toUpperCase();
  if (!(ENTITIES as readonly string[]).includes(entity)) {
    throw new ApiError(400, "Pick the company first (ENP or GCC)");
  }

  const movements = await repo.getMovements(entity, trim(query.itemCode) || undefined);
  const kind = trim(query.kind);

  const filtered = kind ? movements.filter((m) => m.kind === kind) : movements;

  res.json({ success: true, data: filtered.reverse().map(movementToApi) });
}

export { makeStoreId };
