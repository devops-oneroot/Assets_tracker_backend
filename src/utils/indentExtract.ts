import { extractJsonFromDocument, isoDate, num, str } from "./geminiDoc";

/**
 * Reads a bill or quotation - a PDF, or a photo of one - and pulls out enough
 * to pre-fill the New Indent form: every line item, the date, and who it is
 * from. Company, department, who asked for it and the status are the user's
 * to fill in.
 */

export interface ExtractedIndentItem {
  name: string;
  quantity: number;
  unitPrice: number;
}

export interface ExtractedIndentData {
  items: ExtractedIndentItem[];
  date: string;
  vendor: string;
  billNumber: string;
  notes: string;
}

const MAX_ITEMS = 100;

const PROMPT = `You are reading a shop bill, invoice or quotation (a PDF, or a photo/scan of one) for a company in India that is recording the items on it in an indent.

Extract the following into a single JSON object and return ONLY that JSON - no markdown fences, no commentary before or after it.

{
  "items": [               // EVERY line item on the document, in the order printed
    {
      "name": string,      // what the line is, e.g. "LED Bulb 9W"
      "quantity": number,  // how many - 1 if not stated
      "unitPrice": number  // price of ONE unit, including GST if the bill shows GST-inclusive prices - 0 if unclear
    }
  ],
  "date": string,          // the bill/invoice date, as YYYY-MM-DD - else ""
  "vendor": string,        // the shop/seller's name (not the buyer) - else ""
  "billNumber": string,    // the bill/invoice number - else ""
  "notes": string          // any other remark on the document worth keeping - else ""
}

Rules:
- Every field must be present. Use "" for an unknown string, 0 for an unknown number and [] for no items - never null, never omit a key.
- Numbers must be plain JSON numbers, not strings, and not include currency symbols or thousands separators.
- If only a line total is shown, divide it by the quantity to get the unit price.
- Do not include subtotal, tax, discount, round-off or grand-total lines as items.
- Do not invent data that is not on the document.`;

function coerce(raw: unknown): ExtractedIndentData {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const items = (Array.isArray(r.items) ? r.items : [])
    .filter((i): i is Record<string, unknown> => !!i && typeof i === "object")
    .map((i) => {
      const quantity = num(i.quantity);
      return {
        name: str(i.name),
        quantity: quantity > 0 ? quantity : 1,
        unitPrice: Math.max(0, num(i.unitPrice)),
      };
    })
    .filter((i) => i.name)
    .slice(0, MAX_ITEMS);

  return {
    items,
    date: isoDate(r.date),
    vendor: str(r.vendor),
    billNumber: str(r.billNumber),
    notes: str(r.notes),
  };
}

export async function extractIndentFromDocument(
  file: Buffer,
  mimeType: string
): Promise<ExtractedIndentData> {
  return coerce(await extractJsonFromDocument(file, mimeType, PROMPT));
}
