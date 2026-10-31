import type { Request, Response } from "express";
import {
  GATE_PASS_DIRECTIONS,
  newGatePassItemId,
  normalizeGatePass,
  parseGatePassId,
  toApi,
  type GatePassDirection,
  type GatePassEventDoc,
  type GatePassRaw,
} from "../models/GatePass";
import { ENTITIES } from "../models/Asset";
import * as repo from "../repositories/gatePassRepository";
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

function parseJSON<T>(value: unknown, fallback: T): T {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "object") return value as T;
  try {
    return JSON.parse(String(value)) as T;
  } catch {
    return fallback;
  }
}

/** One line for the pass's own trail. Events are only ever appended. */
function makeEvent(
  kind: GatePassEventDoc["kind"],
  note: string,
  opts: { at?: Date | null; by?: string; lines?: GatePassEventDoc["lines"] } = {}
): GatePassEventDoc {
  return {
    _id: newGatePassItemId(),
    kind,
    at: opts.at ?? new Date(),
    note,
    by: opts.by ?? "",
    lines: opts.lines ?? [],
  };
}

function idParam(req: Request): string {
  const raw = String(req.params.id ?? "");
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

async function loadOr404(req: Request): Promise<GatePassRaw> {
  const key = parseGatePassId(idParam(req));
  const pass = key.entity ? await repo.getByKey(key) : null;
  if (!pass) throw new ApiError(404, "Gate pass not found");
  return pass;
}

function buildPayload(body: Record<string, unknown>) {
  const entity = (ENTITIES as readonly string[]).includes(trim(body.entity).toUpperCase())
    ? trim(body.entity).toUpperCase()
    : "";

  const direction = (GATE_PASS_DIRECTIONS as readonly string[]).includes(trim(body.direction))
    ? (trim(body.direction) as GatePassDirection)
    : "outward";

  return {
    entity,
    passNumber: trim(body.passNumber).toUpperCase(),
    direction,
    passDate: toDate(body.passDate),
    purpose: trim(body.purpose),

    partyName: trim(body.partyName),
    partyAddress: trim(body.partyAddress),
    contactPerson: trim(body.contactPerson),
    phone: trim(body.phone),

    vehicleNumber: trim(body.vehicleNumber).toUpperCase(),
    driverName: trim(body.driverName),

    returnable: direction === "outward" && trim(body.returnable) === "true",
    expectedReturnDate: toDate(body.expectedReturnDate),

    items: parseJSON<Record<string, unknown>[]>(body.items, []).map((i) => ({
      _id: trim(i._id) || newGatePassItemId(),
      source: trim(i.source) || "other",
      refCode: trim(i.refCode).toUpperCase(),
      name: trim(i.name),
      quantity: Math.abs(toNumber(i.quantity)),
      unit: trim(i.unit),
      returnedQuantity: Math.abs(toNumber(i.returnedQuantity)),
      remarks: trim(i.remarks),
    })),

    issuedBy: trim(body.issuedBy),
    approvedBy: trim(body.approvedBy),
    securityCheckedBy: trim(body.securityCheckedBy),
    notes: trim(body.notes),
  };
}

function assertRequired(payload: {
  entity: string;
  passNumber: string;
  partyName: string;
  items: { name: string }[];
}): void {
  if (!payload.entity) throw new ApiError(400, "Entity is required (ENP or GCC)");
  if (!payload.passNumber) throw new ApiError(400, "Pass number is required");
  if (!payload.partyName) throw new ApiError(400, "Enter who it is going to or coming from");
  if (!payload.items.some((i) => i.name)) {
    throw new ApiError(400, "Add at least one item to the pass");
  }
}

/* ------------------------------------------------------------------ */
/* GET /api/gate-passes                                                */
/* ------------------------------------------------------------------ */
export async function listGatePasses(req: Request, res: Response): Promise<void> {
  const query = req.query as Record<string, string | undefined>;
  const entity = trim(query.entity).toUpperCase();
  const search = trim(query.search).toLowerCase();
  const direction = trim(query.direction);
  const status = trim(query.status);
  const refCode = trim(query.refCode).toUpperCase();

  let passes = (await repo.getAll(entity || undefined)).map(toApi);

  if (search) {
    passes = passes.filter((p) =>
      [p.passNumber, p.partyName, p.vehicleNumber, p.driverName, p.purpose]
        .concat(p.items.map((i) => `${i.refCode} ${i.name}`))
        .join(" ")
        .toLowerCase()
        .includes(search)
    );
  }
  if (direction) passes = passes.filter((p) => p.direction === direction);
  // "What is still outside" - the question the gate book exists to answer.
  if (status === "pending") passes = passes.filter((p) => p.returnable && p.pendingQuantity > 0);
  if (status === "overdue") passes = passes.filter((p) => p.overdue);
  if (refCode) passes = passes.filter((p) => p.items.some((i) => i.refCode === refCode));

  passes.sort((a, b) => b.passNumber.localeCompare(a.passNumber));

  res.json({ success: true, data: passes });
}

/* ------------------------------------------------------------------ */
/* GET /api/gate-passes/meta/summary                                   */
/* ------------------------------------------------------------------ */
export async function getGatePassSummary(req: Request, res: Response): Promise<void> {
  const entity = trim((req.query as Record<string, string | undefined>).entity).toUpperCase();
  const passes = (await repo.getAll(entity || undefined)).map(toApi);

  const stillOut = passes.filter((p) => p.returnable && p.pendingQuantity > 0);

  res.json({
    success: true,
    data: {
      total: passes.length,
      outward: passes.filter((p) => p.direction === "outward").length,
      inward: passes.filter((p) => p.direction === "inward").length,
      stillOutCount: stillOut.length,
      overdueCount: passes.filter((p) => p.overdue).length,
      stillOut: stillOut
        .sort((a, b) => {
          const at = a.expectedReturnDate ? new Date(a.expectedReturnDate).getTime() : Infinity;
          const bt = b.expectedReturnDate ? new Date(b.expectedReturnDate).getTime() : Infinity;
          return at - bt;
        })
        .slice(0, 10),
    },
  });
}

/* ------------------------------------------------------------------ */
/* GET /api/gate-passes/meta/next-number                               */
/* ------------------------------------------------------------------ */

/**
 * Suggests the next number in a company's series, kept separate per direction
 * so outward and inward each count from their own run.
 */
export async function getNextPassNumber(req: Request, res: Response): Promise<void> {
  const query = req.query as Record<string, string | undefined>;
  const entity = trim(query.entity).toUpperCase();
  const direction = trim(query.direction) === "inward" ? "inward" : "outward";

  if (!(ENTITIES as readonly string[]).includes(entity)) {
    throw new ApiError(400, "Pick the company first (ENP or GCC)");
  }

  const seed = direction === "outward" ? "OGP0001" : "IGP0001";
  const passes = (await repo.getAll(entity)).filter((p) => p.direction === direction);

  const parsed = passes
    .map((p) => /^(.*?)(\d+)\s*$/.exec(p.passNumber.trim()))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ prefix: m[1]!, number: Number(m[2]), width: m[2]!.length }));

  if (!parsed.length) {
    res.json({ success: true, data: { passNumber: seed, entity, direction } });
    return;
  }

  const top = parsed.reduce((a, b) => (b.number > a.number ? b : a));
  res.json({
    success: true,
    data: {
      passNumber: `${top.prefix}${String(top.number + 1).padStart(top.width, "0")}`,
      entity,
      direction,
    },
  });
}

/* ------------------------------------------------------------------ */
/* GET /api/gate-passes/:id                                            */
/* ------------------------------------------------------------------ */
export async function getGatePass(req: Request, res: Response): Promise<void> {
  const pass = await loadOr404(req);
  res.json({ success: true, data: toApi(pass) });
}

/* ------------------------------------------------------------------ */
/* POST /api/gate-passes                                               */
/* ------------------------------------------------------------------ */
export async function createGatePass(req: Request, res: Response): Promise<void> {
  const payload = buildPayload((req.body ?? {}) as Record<string, unknown>);
  assertRequired(payload);

  if (await repo.exists({ entity: payload.entity, passNumber: payload.passNumber })) {
    throw new ApiError(409, `Gate pass ${payload.passNumber} already exists for ${payload.entity}`);
  }

  const now = new Date();
  const pass = normalizeGatePass({
    ...payload,
    events: [
      makeEvent(
        "issued",
        payload.direction === "outward"
          ? `Pass issued to ${payload.partyName}${payload.purpose ? ` · ${payload.purpose}` : ""}`
          : `Received from ${payload.partyName}${payload.purpose ? ` · ${payload.purpose}` : ""}`,
        {
          at: payload.passDate ?? now,
          by: payload.issuedBy,
          lines: payload.items
            .filter((i) => i.name)
            .map((i) => ({
              refCode: i.refCode,
              name: i.name,
              quantity: i.quantity,
              unit: i.unit,
            })),
        }
      ),
    ],
    createdAt: now,
    updatedAt: now,
  });

  await repo.create(pass);
  res.status(201).json({ success: true, message: "Gate pass issued", data: toApi(pass) });
}

/* ------------------------------------------------------------------ */
/* PUT /api/gate-passes/:id                                            */
/* ------------------------------------------------------------------ */
export async function updateGatePass(req: Request, res: Response): Promise<void> {
  const existing = await loadOr404(req);
  const payload = buildPayload((req.body ?? {}) as Record<string, unknown>);
  assertRequired(payload);

  if (payload.passNumber !== existing.passNumber || payload.entity !== existing.entity) {
    throw new ApiError(400, "The pass number and company cannot be changed");
  }

  const pass = normalizeGatePass({
    ...payload,
    // Returns are recorded through their own endpoint, so editing the pass
    // must never quietly undo what has already come back.
    items: payload.items.map((i) => ({
      ...i,
      returnedQuantity:
        existing.items.find((e) => e._id === i._id)?.returnedQuantity ?? i.returnedQuantity,
    })),
    returnedOn: existing.returnedOn,
    closedByPassNumber: existing.closedByPassNumber,
    // The edit form knows nothing about the trail, so it has to be carried
    // over explicitly - rebuilding from the payload alone would wipe every
    // issue and return already recorded against this pass.
    events: [...existing.events, makeEvent("edited", "Pass details edited")],
    createdAt: existing.createdAt,
    updatedAt: new Date(),
  });

  await repo.replace(pass);
  res.json({ success: true, message: "Gate pass updated", data: toApi(pass) });
}

/* ------------------------------------------------------------------ */
/* POST /api/gate-passes/:id/return                                    */
/* ------------------------------------------------------------------ */

/**
 * Records what has come back against an outward pass.
 *
 * Takes a quantity per line so a partial return is honest - three of five
 * chairs back is three, not a closed pass. The pass closes itself once
 * nothing is outstanding.
 */
export async function recordGatePassReturn(req: Request, res: Response): Promise<void> {
  const existing = await loadOr404(req);
  const body = (req.body ?? {}) as Record<string, unknown>;

  if (!existing.returnable) {
    throw new ApiError(400, "This pass was not issued as returnable, so nothing is owed back");
  }

  const returns = parseJSON<Record<string, unknown>[]>(body.returns, []);
  if (!returns.length) throw new ApiError(400, "Record how much has come back");

  const byId = new Map(returns.map((r) => [trim(r._id), Math.abs(toNumber(r.quantity))]));

  /** What came back on this trip, kept for the pass's own trail. */
  const movedBack: { refCode: string; name: string; quantity: number; unit: string }[] = [];

  const items = existing.items.map((item) => {
    const extra = byId.get(item._id);
    if (extra === undefined || extra <= 0) return item;

    const total = item.returnedQuantity + extra;
    if (total > item.quantity) {
      throw new ApiError(
        400,
        `${item.name}: ${item.quantity - item.returnedQuantity} still out, cannot return ${extra}`
      );
    }
    movedBack.push({
      refCode: item.refCode,
      name: item.name,
      quantity: extra,
      unit: item.unit,
    });
    return { ...item, returnedQuantity: total };
  });

  const stillOut = items.reduce((s, i) => s + (i.quantity - i.returnedQuantity), 0);
  const returnedOn = toDate(body.returnedOn) ?? new Date();
  const receivedBy = trim(body.receivedBy);
  const closedBy = trim(body.closedByPassNumber);

  const closing = stillOut <= 0;
  const event = makeEvent(closing ? "closed" : "returned", "", {
    at: returnedOn,
    by: receivedBy,
    lines: movedBack,
  });
  event.note = closing
    ? `Everything is back${closedBy ? ` · closed by ${closedBy}` : ""}`
    : `Part returned · ${Math.round(stillOut * 1000) / 1000} still outside`;

  const pass = normalizeGatePass({
    ...existing,
    items,
    returnedOn: closing ? returnedOn : existing.returnedOn,
    closedByPassNumber: closing
      ? closedBy || existing.closedByPassNumber
      : existing.closedByPassNumber,
    events: [...existing.events, event],
    notes: trim(body.notes) || existing.notes,
    updatedAt: new Date(),
  });

  await repo.replace(pass);

  res.json({
    success: true,
    message: stillOut <= 0 ? "Everything is back - pass closed" : "Return recorded",
    data: toApi(pass),
  });
}

/* ------------------------------------------------------------------ */
/* DELETE /api/gate-passes/:id                                         */
/* ------------------------------------------------------------------ */
export async function deleteGatePass(req: Request, res: Response): Promise<void> {
  const existing = await loadOr404(req);
  await repo.remove({ entity: existing.entity, passNumber: existing.passNumber });
  res.json({ success: true, message: `Gate pass ${existing.passNumber} deleted` });
}
