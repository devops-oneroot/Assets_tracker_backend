import { existsSync, readFileSync } from "fs";
import path from "path";
import PDFDocument from "pdfkit";
import { rupeesInWords } from "./amountInWords";
import { buyerProfile } from "../constants/parties";
import type { GoodsReceiptApi } from "../models/GoodsReceipt";

/**
 * The printed goods receipt note, in the same visual language as the printed
 * purchase order and indent: letterhead, a boxed info table tying the receipt
 * to its PO and the supplier's invoice / challan, the received / rejected /
 * accepted grid (continuing over pages), line remarks, and a signature block
 * for the copy that gets signed and uploaded back.
 */

const INK = "#000000";
const MUTED = "#444444";
const RULE = "#000000";
const SHADE = "#e8e8e8";
const MARGIN = 32;
const STRIP_H = 14;
const DASH = "-";

const LOGO_SIZE = 46;
const WORDMARK_H = 22;
const WORDMARK_MAX_W = 130;

function logoBox(logo: Buffer): { w: number; h: number; wide: boolean } {
  const isPng = logo.length > 24 && logo.readUInt32BE(12) === 0x49484452;
  const ratio = isPng ? logo.readUInt32BE(16) / Math.max(1, logo.readUInt32BE(20)) : 1;
  if (ratio < 1.6) return { w: LOGO_SIZE, h: LOGO_SIZE, wide: false };
  const w = Math.min(WORDMARK_MAX_W, WORDMARK_H * ratio);
  return { w, h: w / ratio, wide: true };
}

const logoCache = new Map<string, Buffer | null>();

function loadLogo(entity: string): Buffer | null {
  if (!logoCache.has(entity)) {
    const file = `${entity.toUpperCase()}.png`;
    const found = [
      path.resolve(__dirname, "..", "..", "assets", "logos", file),
      path.resolve(process.cwd(), "assets", "logos", file),
    ].find((p) => existsSync(p));
    let bytes: Buffer | null = null;
    if (found) {
      try {
        bytes = readFileSync(found);
      } catch {
        bytes = null;
      }
    }
    logoCache.set(entity, bytes);
  }
  return logoCache.get(entity) ?? null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function printDate(value?: Date | string | null): string {
  if (!value) return DASH;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return DASH;
  return `${String(d.getDate()).padStart(2, "0")}-${MONTHS[d.getMonth()]}-${d.getFullYear()}`;
}

function amount(value?: number | null): string {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return DASH;
  return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function qty(value: number): string {
  return Number.isInteger(value)
    ? String(value)
    : value.toLocaleString("en-IN", { maximumFractionDigits: 3 });
}

export async function buildGrnPdf(grn: GoodsReceiptApi): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4", margin: MARGIN, bufferPages: true });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
  });

  const left = MARGIN;
  const right = doc.page.width - MARGIN;
  const width = right - left;
  const top = MARGIN + STRIP_H;
  const bottom = doc.page.height - MARGIN - STRIP_H;
  let y = top;

  const rule = (x1: number, y1: number, x2: number, y2: number, w = 0.8): void => {
    doc.lineWidth(w).strokeColor(RULE).moveTo(x1, y1).lineTo(x2, y2).stroke();
  };
  const box = (x: number, t: number, w: number, h: number, lw = 0.8): void => {
    doc.lineWidth(lw).strokeColor(RULE).rect(x, t, w, h).stroke();
  };

  interface TextOpts {
    bold?: boolean;
    italic?: boolean;
    size?: number;
    align?: "left" | "center" | "right";
    color?: string;
    pad?: number;
  }
  const fontFor = (o: TextOpts) =>
    o.bold ? "Helvetica-Bold" : o.italic ? "Helvetica-Oblique" : "Helvetica";
  const cellText = (text: string, x: number, t: number, w: number, o: TextOpts = {}): void => {
    const pad = o.pad ?? 4;
    doc
      .font(fontFor(o))
      .fontSize(o.size ?? 8.5)
      .fillColor(o.color ?? INK)
      .text(text, x + pad, t, { width: w - pad * 2, align: o.align ?? "left" });
  };
  const measure = (text: string, w: number, o: TextOpts = {}): number => {
    doc.font(fontFor(o)).fontSize(o.size ?? 8.5);
    return doc.heightOfString(text, { width: w - (o.pad ?? 4) * 2 });
  };
  const caption = (text: string): void => {
    cellText(text, left, y, width, { bold: true, size: 8, pad: 0, color: MUTED });
    y += measure(text, width, { bold: true, size: 8, pad: 0 }) + 3;
  };
  const newPage = (): void => {
    doc.addPage();
    y = top;
  };

  /* ---------------- Letterhead ---------------- */

  const company = buyerProfile(grn.entity);
  const companyName = company.name || grn.entity;
  const logo = loadLogo(grn.entity);
  const mark = logo ? logoBox(logo) : null;
  const side = mark && !mark.wide ? mark.w + 10 : 0;
  const above = mark?.wide ? mark.h + 6 : 0;
  const headW = width * 0.6;
  const textX = left + side;
  const textW = headW - side;

  const headH =
    above +
    measure(companyName, textW, { bold: true, size: 12, pad: 0 }) +
    (company.address ? measure(company.address, textW, { size: 7.5, pad: 0 }) + 2 : 0) +
    (company.gstNumber ? 12 : 0);
  const bandH = Math.max(mark && !mark.wide ? mark.h : 0, headH, 30);

  if (logo && mark) {
    try {
      doc.image(logo, left, y, { fit: [mark.w, mark.h], valign: "center" });
    } catch {
      /* a corrupt logo is the same as no logo */
    }
  }
  let hy = y + above;
  cellText(companyName, textX, hy, textW, { bold: true, size: 12, pad: 0 });
  hy += measure(companyName, textW, { bold: true, size: 12, pad: 0 }) + 2;
  if (company.address) {
    cellText(company.address, textX, hy, textW, { size: 7.5, pad: 0, color: MUTED });
    hy += measure(company.address, textW, { size: 7.5, pad: 0 }) + 2;
  }
  if (company.gstNumber) {
    cellText(`GSTIN: ${company.gstNumber}`, textX, hy, textW, { bold: true, size: 7.5, pad: 0 });
  }

  cellText("GOODS RECEIPT NOTE", left + headW, y + 2, width - headW, {
    bold: true,
    size: 13,
    align: "right",
    pad: 0,
  });
  cellText("Material inward record", left + headW, y + 19, width - headW, {
    italic: true,
    size: 7.5,
    align: "right",
    pad: 0,
    color: MUTED,
  });

  y += bandH + 6;
  rule(left, y, right, y, 1);
  y += 8;

  /* ---------------- Info table ---------------- */

  const infoRows: [string, string, string, string][] = [
    ["GRN No.", grn.grnNumber || DASH, "Received On", printDate(grn.date)],
    ["PO No.", grn.poNumber || DASH, "PO Date", printDate(grn.poDate)],
    ["Supplier", grn.supplierName || DASH, "Vendor Code", grn.vendorCode || DASH],
    ["Supplier GSTIN", grn.supplierGst || DASH, "Company", grn.entity || DASH],
    ["Invoice No.", grn.invoiceNumber || DASH, "Invoice Date", printDate(grn.invoiceDate)],
    ["Challan / DC No.", grn.challanNumber || DASH, "Vehicle No.", grn.vehicleNumber || DASH],
  ];
  const colW = width / 2;
  const labelW = colW * 0.36;
  const valueW = colW - labelW;
  const rowH = infoRows.map(([, v1, , v2]) =>
    Math.max(17, measure(v1, valueW, { size: 7.8 }) + 8, measure(v2, valueW, { size: 7.8 }) + 8)
  );
  const infoH = rowH.reduce((a, b) => a + b, 0);
  box(left, y, width, infoH);
  rule(left + colW, y, left + colW, y + infoH, 0.5);
  rule(left + labelW, y, left + labelW, y + infoH, 0.5);
  rule(left + colW + labelW, y, left + colW + labelW, y + infoH, 0.5);
  let iy = y;
  infoRows.forEach(([l1, v1, l2, v2], i) => {
    if (i > 0) rule(left, iy, right, iy, 0.5);
    cellText(l1, left, iy + 4, labelW, { bold: true, size: 7.8 });
    cellText(v1, left + labelW, iy + 4, valueW, { size: 7.8 });
    cellText(l2, left + colW, iy + 4, labelW, { bold: true, size: 7.8 });
    cellText(v2, left + colW + labelW, iy + 4, valueW, { size: 7.8 });
    iy += rowH[i]!;
  });
  y += infoH + 12;

  /* ---------------- Item grid ---------------- */

  caption("MATERIAL RECEIVED");

  const cols = [
    { title: "S.No", w: 0.055, align: "center" as const },
    { title: "Item Description", w: 0.285, align: "left" as const },
    { title: "Unit", w: 0.065, align: "center" as const },
    { title: "Ordered", w: 0.085, align: "right" as const },
    { title: "Received", w: 0.09, align: "right" as const },
    { title: "Rejected", w: 0.085, align: "right" as const },
    { title: "Accepted", w: 0.09, align: "right" as const },
    { title: "Rate", w: 0.1, align: "right" as const },
    { title: "Value (INR)", w: 0.145, align: "right" as const },
  ].map((c) => ({ ...c, px: c.w * width }));
  const xs: number[] = [];
  cols.reduce((x, c) => {
    xs.push(x);
    return x + c.px;
  }, left);

  const HEAD = 18;
  const drawHead = (): void => {
    doc.rect(left, y, width, HEAD).fill(SHADE);
    box(left, y, width, HEAD);
    cols.forEach((c, i) => {
      cellText(c.title, xs[i]!, y + 5, c.px, { bold: true, size: 7.5, align: c.align, pad: 3 });
      if (i > 0) rule(xs[i]!, y, xs[i]!, y + HEAD, 0.5);
    });
    y += HEAD;
  };
  drawHead();

  const TOTAL_H = 20;
  grn.items.forEach((item, n) => {
    const desc = [item.name, item.description].filter(Boolean).join("\n") || DASH;
    const values = [
      item.label || String(n + 1),
      desc,
      item.unit || DASH,
      qty(item.orderedQty),
      qty(item.receivedQty),
      qty(item.rejectedQty),
      qty(item.acceptedQty),
      amount(item.price),
      amount(item.acceptedValue),
    ];
    const itemH = Math.max(20, measure(desc, cols[1]!.px, { size: 8, pad: 3 }) + 10);
    const reserve = n === grn.items.length - 1 ? TOTAL_H : 0;
    if (y + itemH + reserve > bottom) {
      newPage();
      drawHead();
    }
    box(left, y, width, itemH);
    cols.forEach((c, i) => {
      cellText(values[i]!, xs[i]!, y + 6, c.px, {
        size: 8,
        align: c.align,
        pad: 3,
        bold: i === 6,
      });
      if (i > 0) rule(xs[i]!, y, xs[i]!, y + itemH, 0.5);
    });
    y += itemH;
  });

  // Totals row: quantities summed, value of what was accepted.
  box(left, y, width, TOTAL_H);
  [3, 4, 5, 6, 7, 8].forEach((i) => rule(xs[i]!, y, xs[i]!, y + TOTAL_H, 0.5));
  cellText("TOTAL", left, y + 6, xs[4]! - left, { bold: true, size: 8, align: "right", pad: 3 });
  cellText(qty(grn.totals.receivedQty), xs[4]!, y + 6, cols[4]!.px, { bold: true, size: 8, align: "right", pad: 3 });
  cellText(qty(grn.totals.rejectedQty), xs[5]!, y + 6, cols[5]!.px, { bold: true, size: 8, align: "right", pad: 3 });
  cellText(qty(grn.totals.acceptedQty), xs[6]!, y + 6, cols[6]!.px, { bold: true, size: 8, align: "right", pad: 3 });
  cellText(amount(grn.totals.acceptedValue), xs[8]!, y + 6, cols[8]!.px, { bold: true, size: 8, align: "right", pad: 3 });
  y += TOTAL_H + 5;

  const words = `Value accepted (before tax): ${rupeesInWords(grn.totals.acceptedValue)}`;
  cellText(words, left, y, width, { italic: true, size: 8, pad: 0 });
  y += measure(words, width, { size: 8, pad: 0 }) + 12;

  /* ---------------- Remarks ---------------- */

  const lineRemarks = grn.items
    .filter((i) => i.remarks || i.rejectedQty > 0)
    .map((i) => `S.No ${i.label}: ${i.rejectedQty > 0 ? `${qty(i.rejectedQty)} rejected. ` : ""}${i.remarks}`.trim());
  const remarks = [...lineRemarks, grn.notes].filter(Boolean).join("\n");
  if (remarks) {
    const h = measure(remarks, width, { size: 8.5 }) + 10;
    if (y + h + 14 > bottom) newPage();
    caption("REMARKS");
    box(left, y, width, h);
    cellText(remarks, left, y + 5, width, { size: 8.5 });
    y += h + 12;
  }

  /* ---------------- Signatures ---------------- */

  const signW = width / 3;
  const signNames = [grn.receivedBy, grn.inspectedBy, ""].map((n) => (n ? `Name: ${n}` : "Name:"));
  const nameH = Math.max(...signNames.map((n) => measure(n, signW, { size: 8 })));
  const signH = Math.max(70, 18 + 10 + nameH + 30);
  if (y + signH + 14 > bottom) newPage();
  caption("AUTHORISATION");
  box(left, y, width, signH);
  doc.rect(left + 1, y + 1, width - 2, 16).fill(SHADE);
  rule(left, y + 18, right, y + 18, 0.5);
  ["RECEIVED BY", "INSPECTED BY (QC)", "STORE IN-CHARGE"].forEach((t, i) => {
    const x = left + signW * i;
    if (i > 0) rule(x, y, x, y + signH, 0.5);
    cellText(t, x, y + 5, signW, { bold: true, size: 8 });
    cellText(signNames[i]!, x, y + 28, signW, {
      size: 8,
      color: signNames[i] === "Name:" ? MUTED : INK,
    });
    cellText("Signature / Date:", x, y + signH - 20, signW, { size: 8, color: MUTED });
  });

  /* ---------------- Running header / footer ---------------- */

  const stamp = [`GRN No. ${grn.grnNumber || DASH}`, `PO No. ${grn.poNumber || DASH}`, companyName].join(
    "  |  "
  );
  const printed = printDate(new Date());
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i += 1) {
    doc.switchToPage(range.start + i);
    for (const ty of [MARGIN - 2, doc.page.height - MARGIN - STRIP_H + 4]) {
      doc
        .font("Helvetica")
        .fontSize(7)
        .fillColor(MUTED)
        .text(stamp, left, ty, { width: width * 0.7, lineBreak: false });
      doc
        .font("Helvetica")
        .fontSize(7)
        .fillColor(MUTED)
        .text(`Printed: ${printed}  |  Page ${i + 1} of ${range.count}`, left, ty, {
          width,
          align: "right",
          lineBreak: false,
        });
    }
  }

  doc.end();
  return done;
}
