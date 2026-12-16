import { extractJsonFromDocument, isoDate, num, str } from "./geminiDoc";

/**
 * Reads a vendor quotation, invoice, or old PO - a PDF, or a photo/scan of
 * one - and pulls out enough to pre-fill a new purchase order, via Gemini,
 * which reads a document's text, layout and tables (whether born-digital or a
 * photographed page) natively, no separate OCR step needed.
 *
 * Includes the tax as the document states it: the GST mode (GST, CGST+SGST or
 * IGST), the overall rate, each line's own rate, and any discount. A rate the
 * document does not show comes back as null rather than a guess, so the form
 * keeps its own default for it - and the user still reviews before saving.
 */

export interface ExtractedPoItem {
  name: string;
  description: string;
  hsnCode: string;
  quantity: number;
  unit: string;
  /** Unit rate BEFORE GST, so the form can add the tax on top. */
  price: number;
  /** This line's combined GST rate (CGST 9 + SGST 9 = 18), or null if not shown. */
  gstPercent: number | null;
}

/** The tax line styles the PO form supports. */
const GST_MODES = ["GST", "CGST+SGST", "IGST"] as const;

export interface ExtractedPoData {
  supplier: {
    name: string;
    gstNumber: string;
    address: string;
    contactPerson: string;
    phone: string;
    email: string;
  };
  vendorCode: string;
  poDate: string;
  supplierRef: string;
  currency: string;
  paymentTerms: string;
  items: ExtractedPoItem[];
  /** "GST" | "CGST+SGST" | "IGST", or "" when the document shows no tax. */
  gstMode: string;
  /** The main combined GST rate, or null if the document shows none. */
  gstPercent: number | null;
  /** Total discount in rupees, 0 if none. */
  discount: number;
  notes: string;
}

const MAX_ITEMS = 200;

const PROMPT = `You are reading a vendor quotation, invoice, or purchase order document (a PDF, or a photo/scan of one) for a construction/procurement company in India.

Extract the following into a single JSON object and return ONLY that JSON - no markdown fences, no commentary before or after it.

{
  "supplier": {
    "name": string,        // the vendor/supplier company's name (not the buyer)
    "gstNumber": string,   // their GSTIN, e.g. "29BCQPH9380B1Z8" - empty string if not found
    "address": string,     // their postal address - empty string if not found
    "contactPerson": string,
    "phone": string,
    "email": string
  },
  "vendorCode": string,       // the vendor's own reference/code for themselves, if printed - else ""
  "poDate": string,           // the document's date, as YYYY-MM-DD - else ""
  "supplierRef": string,      // their quotation/invoice number, e.g. "SG-QTN-110" - else ""
  "currency": string,         // ISO code, e.g. "INR" - default "INR" if not stated
  "paymentTerms": string,     // e.g. "50% advance, 50% on delivery" - else ""
  "items": [
    {
      "name": string,          // short item name
      "description": string,   // longer spec/description, if separate from the name - else ""
      "hsnCode": string,        // HSN/SAC code if a column for it exists - else ""
      "quantity": number,
      "unit": string,           // e.g. "NOS", "KG", "MTR", "SQFT" - else ""
      "price": number,          // unit rate BEFORE GST (the taxable rate), not the line total
      "gstPercent": number      // this line's TOTAL GST rate, e.g. 18 (for CGST 9% + SGST 9% use 18) - -1 if not shown
    }
  ],
  "gstMode": string,          // "CGST+SGST" if the tax is split into CGST and SGST (or UTGST); "IGST" if IGST is charged; "GST" if a single GST line is shown; "" if no tax is shown
  "gstPercent": number,       // the main TOTAL GST rate on the document, e.g. 18 (CGST 9% + SGST 9% = 18) - -1 if not shown
  "discount": number,         // total discount amount in rupees, before tax - 0 if none
  "notes": string   // any other relevant remark on the document worth keeping - else ""
}

Rules:
- Every field must be present. Use "" for an unknown string and 0 for an unknown number - never null, never omit a key.
- "items" must be an array, even if empty.
- Numbers must be plain JSON numbers, not strings, and not include currency symbols or thousands separators.
- "price" must exclude GST. If the document only shows GST-inclusive rates, work back to the pre-GST rate using the GST rate.
- GST rates are always the combined rate: CGST 9% + SGST 9% is 18, IGST 18% is 18. If each line has its own rate, give each line its own "gstPercent"; "gstPercent" at the top level is the rate used on most of the value.
- Use -1 (not 0) for a GST rate the document does not show. Use 0 only when the document explicitly shows 0% / exempt / nil-rated.
- Do not include tax, discount, freight, round-off or total lines as items.
- Do not invent data that is not on the document.`;

/** A GST rate from the model: a real 0-100 number, or null for "not shown". */
function rate(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return Math.round(n * 100) / 100;
}

function coerce(raw: unknown): ExtractedPoData {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const s = (r.supplier && typeof r.supplier === "object" ? r.supplier : {}) as Record<
    string,
    unknown
  >;

  const rawItems = Array.isArray(r.items) ? r.items : [];
  const items: ExtractedPoItem[] = rawItems.slice(0, MAX_ITEMS).map((it) => {
    const item = (it && typeof it === "object" ? it : {}) as Record<string, unknown>;
    return {
      name: str(item.name),
      description: str(item.description),
      hsnCode: str(item.hsnCode),
      quantity: num(item.quantity),
      unit: str(item.unit),
      price: num(item.price),
      gstPercent: rate(item.gstPercent),
    };
  });

  // "CGST + SGST" and "cgst+sgst" both become "CGST+SGST".
  const mode = str(r.gstMode).toUpperCase().replace(/\s+/g, "");

  return {
    supplier: {
      name: str(s.name),
      gstNumber: str(s.gstNumber).toUpperCase(),
      address: str(s.address),
      contactPerson: str(s.contactPerson),
      phone: str(s.phone),
      email: str(s.email).toLowerCase(),
    },
    vendorCode: str(r.vendorCode),
    poDate: isoDate(r.poDate),
    supplierRef: str(r.supplierRef),
    currency: str(r.currency).toUpperCase() || "INR",
    paymentTerms: str(r.paymentTerms),
    items,
    gstMode: (GST_MODES as readonly string[]).includes(mode) ? mode : "",
    gstPercent: rate(r.gstPercent),
    discount: Math.max(0, num(r.discount)),
    notes: str(r.notes),
  };
}

export async function extractPurchaseOrderFromPdf(
  file: Buffer,
  mimeType: string
): Promise<ExtractedPoData> {
  return coerce(await extractJsonFromDocument(file, mimeType, PROMPT));
}
