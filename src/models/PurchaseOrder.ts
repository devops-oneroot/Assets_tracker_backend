import { randomUUID } from "crypto";
import type { PartyDoc } from "../constants/parties";
import { asDate, type StoredFileDoc } from "./Asset";

/** Where a PO is in its life: raised, sent out, approved, received, cancelled. */
export const PO_STATUSES = [
  "Draft",
  "Sent",
  "Approved",
  "Partially Received",
  "Received",
  "Cancelled",
] as const;
export type PoStatus = (typeof PO_STATUSES)[number];

/**
 * How the tax line is presented on the printed order.
 *
 * "GST" prints a single combined line, matching the format already in use. The
 * split modes are for when the document has to show the components: CGST+SGST
 * within the state, IGST for a supplier outside it.
 */
export const GST_MODES = ["GST", "CGST+SGST", "IGST"] as const;
export type GstMode = (typeof GST_MODES)[number];

/** What the unit column offers. Free text is accepted too. */
export const PO_UNITS = [
  "NOS",
  "Lot",
  "Set",
  "Box",
  "Pkt",
  "Kg",
  "Ltr",
  "Mtr",
  "RMT",
  "SQFT",
  "Hrs",
  "Days",
] as const;

/**
 * What a row of the grid is.
 *
 * "heading" names a group ("Kitchen Wood") and carries no money; "sub" is a
 * priced member of the group above it; "item" is a priced row standing on its
 * own. Together they produce the 1 / a / b / c / 2 / 3 numbering the existing
 * orders use, which cannot be inferred from position alone - a plain item after
 * a group has to be able to end that group.
 */
export const PO_ITEM_KINDS = ["item", "heading", "sub"] as const;
export type PoItemKind = (typeof PO_ITEM_KINDS)[number];

export interface PoItemDoc {
  _id: string;
  kind: PoItemKind;
  name: string;
  description: string;
  hsnCode: string;
  quantity: number;
  unit: string;
  price: number;
  /**
   * This line's own GST rate, e.g. 5, 18, or 0 for an exempt item. Orders saved
   * before rates were per line have none stored, and read the order's rate.
   */
  gstPercent: number;
}

export interface SupplierDoc extends PartyDoc {
  contactPerson: string;
  phone: string;
  email: string;
}

/**
 * One payment advice raised against this order.
 *
 * An order can carry several - a vendor billing in stages gets one per
 * invoice, which is what the previous/present supply columns are for: each
 * advice records what had been billed before it and what this invoice adds.
 *
 * The parties and order values are copied from the order when an advice is
 * first raised, then kept here, because an advice is a record of what was
 * certified on the day. Editing the order later must not rewrite a payment
 * already recommended and signed.
 */
export interface PaymentAdviceDoc {
  _id: string;

  /** Supplier block - defaults from the order, but the PAN is only ever here. */
  supplierName: string;
  supplierAddress: string;
  supplierGstNumber: string;
  supplierPan: string;

  /** The site/project being billed against. */
  projectName: string;
  projectAddress: string;
  projectGstNumber: string;
  projectPan: string;

  creditPeriod: string;
  natureOfSupply: string;
  paymentTerms: string;

  invoiceNumber: string;
  invoiceDate: Date | null;
  invoiceReceivedDate: Date | null;
  paymentDueDate: Date | null;

  originalPoValue: number;
  amendedPoValue: number;
  finalPoValue: number;

  previousBillDate: Date | null;
  previousValueOfSupply: number;
  presentBillDate: Date | null;
  presentValueOfSupply: number;
  valueOfTax: number;
  percentOfSupply: number;

  /** Deductions, each subtracted from the bill to reach what is actually paid. */
  tds: number;
  advancePaid: number;
  debits: number;
  retention: number;
  holdOther: number;

  paymentRecommend: string;
  preparedBy: string;
  checkedBy: string;
  approvedBy: string;

  createdAt: Date;
  updatedAt: Date;
}

/** Derived money for an advice - recomputed on read, never trusted from the client. */
export interface PaymentAdviceTotals {
  totalInvoiceValue: number;
  totalBillValue: number;
  totalDeductions: number;
  balancePayable: number;
}

export function computeAdviceTotals(a: PaymentAdviceDoc): PaymentAdviceTotals {
  const totalInvoiceValue = round2(a.presentValueOfSupply + a.valueOfTax);
  const totalDeductions = round2(
    a.tds + a.advancePaid + a.debits + a.retention + a.holdOther
  );

  return {
    totalInvoiceValue,
    totalBillValue: totalInvoiceValue,
    totalDeductions,
    balancePayable: round2(totalInvoiceValue - totalDeductions),
  };
}

export interface PurchaseOrderRaw {
  /** Buying company — the DynamoDB partition key. */
  entity: string;
  /** PO number as printed, e.g. "049/2025-26" — the sort key. */
  poNumber: string;
  poDate: Date | null;

  /** Buyer block, copied from the entity profile when the PO is raised. */
  buyer: PartyDoc;
  supplier: SupplierDoc;
  /** Where the goods go. Usually the buyer's own address. */
  deliverTo: PartyDoc;

  /** The supplier's own code in the buyer's vendor master, if one exists. */
  vendorCode: string;
  /** ISO currency the order is priced in — "INR" unless stated otherwise. */
  currency: string;
  /** The supplier's own quotation reference, and anything else being cited. */
  supplierRef: string;
  otherReference: string;
  /** How the vendor gets paid, printed as its own header field, e.g. "50% advance, 50% on delivery". */
  paymentTerms: string;
  /** The job or contract this order is raised against, e.g. "Construction of Warehouse". */
  project: string;
  /** The buying team that raised the order, e.g. "ENP / PROJECTS". */
  purchasingGroup: string;

  items: PoItemDoc[];

  /** Flat discount off the line total, in rupees. */
  discount: number;
  /**
   * The default rate new lines start with. Each line carries its own rate, which
   * is what the tax is actually charged at.
   */
  gstPercent: number;
  gstMode: GstMode | string;
  /**
   * Rounds the grand total to the nearest rupee (115.4 -> 115, 115.5 -> 116).
   * Set on every order created from this change on; older orders keep their
   * exact total so a reprint matches the copy already sent.
   */
  roundTotal: boolean;

  status: PoStatus | string;
  expectedDate: Date | null;
  department: string;
  requestedBy: string;
  approvedBy: string;

  /** Numbered terms printed under the grid. */
  terms: string[];
  notes: string;
  /** Quotes, proposals, signed copies. */
  attachments: StoredFileDoc[];
  /** Payment advices raised against this order, oldest first. */
  paymentAdvices: PaymentAdviceDoc[];

  createdAt: Date;
  updatedAt: Date;
}

export const newId = (): string => randomUUID();

const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number): number => Math.round(n * 100) / 100;
/** True for a stored value, including 0. An absent or blank one is false. */
export const hasValue = (v: unknown): boolean =>
  v !== undefined && v !== null && !(typeof v === "string" && v.trim() === "");

function asFile(value: unknown): StoredFileDoc | null {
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

function asParty(value: unknown): PartyDoc {
  const p = (value ?? {}) as Record<string, unknown>;
  return {
    name: str(p.name),
    address: str(p.address),
    gstNumber: str(p.gstNumber).toUpperCase(),
  };
}

/** Reads a row's kind, falling back to the older `isHeading` boolean. */
function asKind(row: Record<string, unknown>): PoItemKind {
  const kind = str(row.kind);
  if ((PO_ITEM_KINDS as readonly string[]).includes(kind)) return kind as PoItemKind;
  return row.isHeading === true || row.isHeading === "true" ? "heading" : "item";
}

function asArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? (value.filter((v) => v && typeof v === "object") as Record<string, unknown>[])
    : [];
}

/**
 * Normalises a raw DynamoDB item into a complete purchase order: every field
 * present, dates revived from ISO strings, arrays never undefined.
 *
 * As with assets, DynamoDB has no schema, so this is the single place that
 * guarantees the shape the rest of the app relies on.
 */
export function normalizePurchaseOrder(raw: Record<string, unknown>): PurchaseOrderRaw {
  const sup = (raw.supplier ?? {}) as Record<string, unknown>;
  const orderRate = num(raw.gstPercent);

  return {
    entity: str(raw.entity).toUpperCase(),
    poNumber: str(raw.poNumber).trim(),
    poDate: asDate(raw.poDate),

    buyer: asParty(raw.buyer),
    supplier: {
      ...asParty(raw.supplier),
      contactPerson: str(sup.contactPerson),
      phone: str(sup.phone),
      email: str(sup.email).toLowerCase(),
    },
    deliverTo: asParty(raw.deliverTo),

    vendorCode: str(raw.vendorCode),
    currency: str(raw.currency).toUpperCase() || "INR",
    supplierRef: str(raw.supplierRef),
    otherReference: str(raw.otherReference),
    paymentTerms: str(raw.paymentTerms),
    project: str(raw.project),
    purchasingGroup: str(raw.purchasingGroup),

    items: asArray(raw.items).map((i) => {
      const kind = asKind(i);
      return {
        _id: str(i._id) || newId(),
        kind,
        name: str(i.name),
        description: str(i.description),
        hsnCode: str(i.hsnCode),
        quantity: num(i.quantity),
        unit: str(i.unit),
        price: num(i.price),
        gstPercent: kind === "heading" ? 0 : hasValue(i.gstPercent) ? num(i.gstPercent) : orderRate,
      };
    }),

    discount: num(raw.discount),
    gstPercent: orderRate,
    gstMode: (GST_MODES as readonly string[]).includes(str(raw.gstMode))
      ? str(raw.gstMode)
      : "GST",
    roundTotal: raw.roundTotal === true || raw.roundTotal === "true",

    status: (PO_STATUSES as readonly string[]).includes(str(raw.status))
      ? str(raw.status)
      : "Draft",
    expectedDate: asDate(raw.expectedDate),
    department: str(raw.department),
    requestedBy: str(raw.requestedBy),
    approvedBy: str(raw.approvedBy),

    terms: Array.isArray(raw.terms) ? raw.terms.map(str).filter(Boolean) : [],
    notes: str(raw.notes),
    attachments: Array.isArray(raw.attachments)
      ? raw.attachments.map(asFile).filter((f): f is StoredFileDoc => !!f)
      : [],
    paymentAdvices: asArray(raw.paymentAdvices).map(normalizePaymentAdvice),

    createdAt: asDate(raw.createdAt) ?? new Date(),
    updatedAt: asDate(raw.updatedAt) ?? new Date(),
  };
}

/** Fills out one payment advice: every field present, dates revived, money numeric. */
export function normalizePaymentAdvice(raw: Record<string, unknown>): PaymentAdviceDoc {
  return {
    _id: str(raw._id) || newId(),

    supplierName: str(raw.supplierName),
    supplierAddress: str(raw.supplierAddress),
    supplierGstNumber: str(raw.supplierGstNumber).toUpperCase(),
    supplierPan: str(raw.supplierPan).toUpperCase(),

    projectName: str(raw.projectName),
    projectAddress: str(raw.projectAddress),
    projectGstNumber: str(raw.projectGstNumber).toUpperCase(),
    projectPan: str(raw.projectPan).toUpperCase(),

    creditPeriod: str(raw.creditPeriod),
    natureOfSupply: str(raw.natureOfSupply),
    paymentTerms: str(raw.paymentTerms),

    invoiceNumber: str(raw.invoiceNumber),
    invoiceDate: asDate(raw.invoiceDate),
    invoiceReceivedDate: asDate(raw.invoiceReceivedDate),
    paymentDueDate: asDate(raw.paymentDueDate),

    originalPoValue: num(raw.originalPoValue),
    amendedPoValue: num(raw.amendedPoValue),
    finalPoValue: num(raw.finalPoValue),

    previousBillDate: asDate(raw.previousBillDate),
    previousValueOfSupply: num(raw.previousValueOfSupply),
    presentBillDate: asDate(raw.presentBillDate),
    presentValueOfSupply: num(raw.presentValueOfSupply),
    valueOfTax: num(raw.valueOfTax),
    percentOfSupply: num(raw.percentOfSupply),

    tds: num(raw.tds),
    advancePaid: num(raw.advancePaid),
    debits: num(raw.debits),
    retention: num(raw.retention),
    holdOther: num(raw.holdOther),

    paymentRecommend: str(raw.paymentRecommend),
    preparedBy: str(raw.preparedBy),
    checkedBy: str(raw.checkedBy),
    approvedBy: str(raw.approvedBy),

    createdAt: asDate(raw.createdAt) ?? new Date(),
    updatedAt: asDate(raw.updatedAt) ?? new Date(),
  };
}

/* ------------------------------------------------------------------ */
/* Derived money                                                       */
/* ------------------------------------------------------------------ */

export interface PoTotals {
  /** Sum of every priced line. Heading rows contribute nothing. */
  subTotal: number;
  discount: number;
  /** What GST is charged on: subTotal less the discount. */
  taxableAmount: number;
  gstAmount: number;
  /** Half of gstAmount each, and 0 unless the mode is CGST+SGST. */
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  /** What rounding to the nearest rupee added (+) or took off (-). 0 when not rounded. */
  roundOff: number;
  grandTotal: number;
  itemCount: number;
  /** The tax summed per rate, lowest rate first, for the totals ladder. */
  taxBreakdown: TaxSlab[];
}

/** Everything charged at one GST rate. */
export interface TaxSlab {
  rate: number;
  taxableAmount: number;
  gstAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
}

/** One line's tax. Every field is 0 for a heading. */
export interface LineTax {
  /** The line amount after its share of the discount. */
  taxableAmount: number;
  gstAmount: number;
  /** Half the tax each, outside IGST. */
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
}

export const lineAmount = (item: PoItemDoc): number =>
  item.kind === "heading" ? 0 : round2(item.quantity * item.price);

/**
 * Works out the tax on every line, in the order's own item order.
 *
 * The flat discount is shared across priced lines in proportion to their amount,
 * so lines at different rates each lose their fair part of it; the last line
 * takes up the rounding so the shares sum to the discount exactly.
 *
 * Tax is rounded per line, as invoices print it. Under CGST+SGST each half is
 * rounded on its own, so the two halves are always equal.
 */
export function computeLineTaxes(po: PurchaseOrderRaw): LineTax[] {
  const amounts = po.items.map(lineAmount);
  const subTotal = round2(amounts.reduce((s, a) => s + a, 0));
  const discount = round2(Math.min(Math.max(0, po.discount), subTotal));

  const lastPriced = amounts.reduce((last, a, i) => (a !== 0 ? i : last), -1);
  let discountLeft = discount;

  return po.items.map((item, i) => {
    const amount = amounts[i] ?? 0;
    if (item.kind === "heading" || amount === 0) {
      return { taxableAmount: 0, gstAmount: 0, cgstAmount: 0, sgstAmount: 0, igstAmount: 0 };
    }

    const share =
      i === lastPriced ? discountLeft : round2(subTotal ? (discount * amount) / subTotal : 0);
    discountLeft = round2(discountLeft - share);
    const taxableAmount = round2(amount - share);
    const rate = item.gstPercent;

    if (po.gstMode === "IGST") {
      const igst = round2((taxableAmount * rate) / 100);
      return { taxableAmount, gstAmount: igst, cgstAmount: 0, sgstAmount: 0, igstAmount: igst };
    }

    const half = round2((taxableAmount * rate) / 200);
    return {
      taxableAmount,
      gstAmount: round2(half * 2),
      cgstAmount: half,
      sgstAmount: half,
      igstAmount: 0,
    };
  });
}

/**
 * Recomputes every figure on the order from the lines up.
 *
 * Nothing here is stored for the document to read back: a total derived from
 * quantities and rates would drift the moment a line was edited, and a PO whose
 * printed total disagrees with its own grid is worse than useless.
 */
export function computeTotals(po: PurchaseOrderRaw): PoTotals {
  const priced = po.items.filter((i) => i.kind !== "heading");
  const subTotal = round2(priced.reduce((sum, i) => sum + lineAmount(i), 0));

  // A discount can never take the order below zero.
  const discount = round2(Math.min(Math.max(0, po.discount), subTotal));
  const taxableAmount = round2(subTotal - discount);

  const lines = computeLineTaxes(po);
  const slabs = new Map<number, TaxSlab>();
  po.items.forEach((item, i) => {
    if (item.kind === "heading") return;
    const line = lines[i]!;
    const slab = slabs.get(item.gstPercent) ?? {
      rate: item.gstPercent,
      taxableAmount: 0,
      gstAmount: 0,
      cgstAmount: 0,
      sgstAmount: 0,
      igstAmount: 0,
    };
    slab.taxableAmount = round2(slab.taxableAmount + line.taxableAmount);
    slab.gstAmount = round2(slab.gstAmount + line.gstAmount);
    slab.cgstAmount = round2(slab.cgstAmount + line.cgstAmount);
    slab.sgstAmount = round2(slab.sgstAmount + line.sgstAmount);
    slab.igstAmount = round2(slab.igstAmount + line.igstAmount);
    slabs.set(item.gstPercent, slab);
  });
  const taxBreakdown = [...slabs.values()].sort((a, b) => a.rate - b.rate);

  // When every line shares one rate - every order saved before rates were per
  // line, and most since - the tax is worked out once on the order total, as it
  // always was, so a reprinted order matches the copy already sent to the paisa.
  // Per-line rounding is only used when the rates actually differ.
  if (taxBreakdown.length === 1) {
    const rate = taxBreakdown[0]!.rate;
    const whole = round2((taxableAmount * rate) / 100);
    const half = round2(whole / 2);
    const igst = po.gstMode === "IGST";
    taxBreakdown[0] = {
      rate,
      taxableAmount,
      gstAmount: whole,
      cgstAmount: igst ? 0 : half,
      // The second half absorbs any rounding so the two always sum to the tax.
      sgstAmount: igst ? 0 : round2(whole - half),
      igstAmount: igst ? whole : 0,
    };
  }

  const sum = (pick: (s: TaxSlab) => number) =>
    round2(taxBreakdown.reduce((total, s) => total + pick(s), 0));
  const gstAmount = sum((s) => s.gstAmount);
  const split = po.gstMode === "CGST+SGST";

  const exact = round2(taxableAmount + gstAmount);
  // Half a rupee rounds up: 115.4 -> 115, 115.5 -> 116.
  const grandTotal = po.roundTotal ? Math.round(exact) : exact;

  return {
    subTotal,
    discount,
    taxableAmount,
    gstAmount,
    cgstAmount: split ? sum((s) => s.cgstAmount) : 0,
    sgstAmount: split ? sum((s) => s.sgstAmount) : 0,
    igstAmount: sum((s) => s.igstAmount),
    roundOff: round2(grandTotal - exact),
    grandTotal,
    itemCount: priced.length,
    taxBreakdown,
  };
}

/**
 * The printed S.No for each row: a heading takes the next number, the sub-rows
 * beneath it take letters, and a plain item takes the next number and closes the
 * group. A sub-row with no heading above it is treated as a plain item rather
 * than printing a stray "a".
 */
export function itemLabels(items: PoItemDoc[]): string[] {
  let group = 0;
  let letter = 0;
  let openGroup = false;

  return items.map((item) => {
    if (item.kind === "heading") {
      group += 1;
      letter = 0;
      openGroup = true;
      return String(group);
    }
    if (item.kind === "sub" && openGroup) {
      const index = letter;
      letter += 1;
      // a, b, c … then aa, ab if a group ever runs past 26 rows.
      return index < 26
        ? String.fromCharCode(97 + index)
        : `${String.fromCharCode(96 + Math.floor(index / 26))}${String.fromCharCode(
            97 + (index % 26)
          )}`;
    }
    openGroup = false;
    group += 1;
    return String(group);
  });
}

/* ------------------------------------------------------------------ */
/* Storage + API shapes                                                */
/* ------------------------------------------------------------------ */

/** Everything the search box looks at, lowercased into one attribute. */
export function buildSearchText(po: PurchaseOrderRaw): string {
  return [
    po.poNumber,
    po.supplier.name,
    po.supplier.gstNumber,
    po.supplier.contactPerson,
    po.vendorCode,
    po.supplierRef,
    po.otherReference,
    po.project,
    po.purchasingGroup,
    po.department,
    po.requestedBy,
    po.approvedBy,
    ...po.items.map((i) => `${i.name} ${i.description}`),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

/**
 * Turns a PO into the plain item DynamoDB stores (Dates become ISO strings).
 *
 * The totals ride along as stored attributes purely so the register can sort and
 * filter on order value in the database. `toApi` recomputes them on read, so a
 * stale copy can never reach the printed document.
 */
export function toItem(po: PurchaseOrderRaw): Record<string, unknown> {
  const item = JSON.parse(JSON.stringify(po)) as Record<string, unknown>;
  const totals = computeTotals(po);
  item.searchText = buildSearchText(po);
  item.subTotal = totals.subTotal;
  item.grandTotal = totals.grandTotal;
  return item;
}

/** PO numbers are only unique within a company, so both identify the record. */
export const ID_SEPARATOR = "~";

export const makeId = (entity: string, poNumber: string): string =>
  `${entity}${ID_SEPARATOR}${poNumber}`;

export function parseId(id: string): { entity: string; poNumber: string } {
  const at = id.indexOf(ID_SEPARATOR);
  if (at < 0) return { entity: "", poNumber: id.trim() };
  return {
    entity: id.slice(0, at).trim().toUpperCase(),
    poNumber: id.slice(at + 1).trim(),
  };
}

export type PoItemApi = PoItemDoc & LineTax & { label: string; amount: number };

export type PaymentAdviceApi = PaymentAdviceDoc & { totals: PaymentAdviceTotals };

export type PurchaseOrderApi = PurchaseOrderRaw & {
  _id: string;
  id: string;
  totals: PoTotals;
  items: PoItemApi[];
  paymentAdvices: PaymentAdviceApi[];
};

/** The API response shape: the stored order plus its derived money and labels. */
export function toApi(po: PurchaseOrderRaw): PurchaseOrderApi {
  const id = makeId(po.entity, po.poNumber);
  const labels = itemLabels(po.items);
  const lineTaxes = computeLineTaxes(po);

  return {
    ...po,
    _id: id,
    id,
    totals: computeTotals(po),
    items: po.items.map((item, i) => ({
      ...item,
      ...lineTaxes[i]!,
      label: labels[i] ?? String(i + 1),
      amount: lineAmount(item),
    })),
    paymentAdvices: po.paymentAdvices.map((a) => ({ ...a, totals: computeAdviceTotals(a) })),
  };
}
