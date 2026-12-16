import { existsSync, readFileSync } from "fs";
import path from "path";
import PDFDocument from "pdfkit";
import { rupeesInWords } from "./amountInWords";
import { buyerProfile } from "../constants/parties";
import type { IndentApi } from "../models/Indent";

/**
 * The printed indent - one page, in the same visual language as the printed
 * purchase order: letterhead with the company logo, a boxed document-info
 * table, the item grid with its total and amount in words, the item photo, and
 * a three-way signature block (requested / approved / store) for the copy that
 * gets signed and uploaded back as an attachment.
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

/** backend/assets/logos/<ENTITY>.png - the same files the PO letterhead uses. */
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

/**
 * The item photo as a JPEG pdfkit can embed. Cloudinary converts on the fly
 * (f_jpg, capped width), which also covers WEBP/HEIC uploads pdfkit cannot
 * read. Any failure just leaves the photo off - the PDF must always build.
 */
async function loadPhoto(url: string): Promise<Buffer | null> {
  if (!url.includes("/upload/")) return null;
  const jpgUrl = url.replace("/upload/", "/upload/f_jpg,q_80,w_700/");
  try {
    const res = await fetch(jpgUrl, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch {
    return null;
  }
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function printDate(value?: Date | string | null): string {
  if (!value) return DASH;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return DASH;
  return `${String(d.getDate()).padStart(2, "0")}-${MONTHS[d.getMonth()]}-${d.getFullYear()}`;
}

/** Indian grouping; the built-in fonts have no rupee glyph, so figures print bare. */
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

export async function buildIndentPdf(indent: IndentApi): Promise<Buffer> {
  const photo =
    indent.photo && indent.photo.resourceType === "image" && indent.photo.format !== "pdf"
      ? await loadPhoto(indent.photo.url)
      : null;

  const doc = new PDFDocument({ size: "A4", margin: MARGIN, bufferPages: true });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
  });

  const left = MARGIN;
  const right = doc.page.width - MARGIN;
  const width = right - left;
  const bottom = doc.page.height - MARGIN - STRIP_H;
  let y = MARGIN + STRIP_H;

  const rule = (x1: number, y1: number, x2: number, y2: number, w = 0.8): void => {
    doc.lineWidth(w).strokeColor(RULE).moveTo(x1, y1).lineTo(x2, y2).stroke();
  };
  const box = (x: number, top: number, w: number, h: number, lw = 0.8): void => {
    doc.lineWidth(lw).strokeColor(RULE).rect(x, top, w, h).stroke();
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
  const cellText = (text: string, x: number, top: number, w: number, o: TextOpts = {}): void => {
    const pad = o.pad ?? 4;
    doc
      .font(fontFor(o))
      .fontSize(o.size ?? 8.5)
      .fillColor(o.color ?? INK)
      .text(text, x + pad, top, { width: w - pad * 2, align: o.align ?? "left" });
  };
  const measure = (text: string, w: number, o: TextOpts = {}): number => {
    doc.font(fontFor(o)).fontSize(o.size ?? 8.5);
    return doc.heightOfString(text, { width: w - (o.pad ?? 4) * 2 });
  };
  const caption = (text: string): void => {
    cellText(text, left, y, width, { bold: true, size: 8, pad: 0, color: MUTED });
    y += measure(text, width, { bold: true, size: 8, pad: 0 }) + 3;
  };

  /* ---------------- Letterhead ---------------- */

  const company = buyerProfile(indent.entity);
  const companyName = company.name || indent.entity;
  const logo = loadLogo(indent.entity);
  const mark = logo ? logoBox(logo) : null;
  const side = mark && !mark.wide ? mark.w + 10 : 0;
  const above = mark?.wide ? mark.h + 6 : 0;

  const headW = width * 0.62;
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

  cellText("INDENT", left + headW, y + 2, width - headW, {
    bold: true,
    size: 14,
    align: "right",
    pad: 0,
  });
  cellText("Material requisition", left + headW, y + 19, width - headW, {
    italic: true,
    size: 7.5,
    align: "right",
    pad: 0,
    color: MUTED,
  });

  y += bandH + 6;
  rule(left, y, right, y, 1);
  y += 8;

  /* ---------------- Document info ---------------- */

  const infoRows: [string, string, string, string][] = [
    ["Indent No.", indent.indentNumber || DASH, "Date", printDate(indent.date)],
    ["Company", indent.entity || DASH, "Status", indent.status.toUpperCase()],
    ["Department", indent.department || DASH, "Requested By", indent.requestedBy || DASH],
    ["Approved By", indent.approvedBy || DASH, "No. of Items", String(indent.items.length)],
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

  caption("ITEM DETAILS");

  const cols = [
    { title: "S.No", w: 0.07, align: "center" as const },
    { title: "Item Description", w: 0.47, align: "left" as const },
    { title: "Qty", w: 0.1, align: "right" as const },
    { title: "Rate (INR)", w: 0.16, align: "right" as const },
    { title: "Amount (INR)", w: 0.2, align: "right" as const },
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
      cellText(c.title, xs[i]!, y + 5, c.px, { bold: true, size: 8, align: c.align });
      if (i > 0) rule(xs[i]!, y, xs[i]!, y + HEAD, 0.5);
    });
    y += HEAD;
  };
  drawHead();

  const TOTAL_H = 20;
  indent.items.forEach((item, n) => {
    const values = [
      String(n + 1),
      item.name || DASH,
      qty(item.quantity),
      amount(item.unitPrice),
      amount(item.amount),
    ];
    const itemH = Math.max(20, measure(values[1]!, cols[1]!.px, { size: 8.5 }) + 10);
    // A long list carries on over the page with its column headings repeated;
    // the last row keeps room for the total beneath it.
    const reserve = n === indent.items.length - 1 ? TOTAL_H : 0;
    if (y + itemH + reserve > bottom) {
      doc.addPage();
      y = MARGIN + STRIP_H;
      drawHead();
    }
    box(left, y, width, itemH);
    cols.forEach((c, i) => {
      cellText(values[i]!, xs[i]!, y + 6, c.px, { size: 8.5, align: c.align });
      if (i > 0) rule(xs[i]!, y, xs[i]!, y + itemH, 0.5);
    });
    y += itemH;
  });

  const totalLabelX = xs[3]!;
  box(left, y, width, TOTAL_H);
  rule(totalLabelX, y, totalLabelX, y + TOTAL_H, 0.5);
  rule(xs[4]!, y, xs[4]!, y + TOTAL_H, 0.5);
  cellText("TOTAL", totalLabelX, y + 6, cols[3]!.px, { bold: true, size: 8.5, align: "right" });
  cellText(amount(indent.amount), xs[4]!, y + 6, cols[4]!.px, { bold: true, size: 8.5, align: "right" });
  y += TOTAL_H + 5;

  cellText(`Amount in words: ${rupeesInWords(indent.amount)}`, left, y, width, {
    italic: true,
    size: 8,
    pad: 0,
  });
  y += measure(`Amount in words: ${rupeesInWords(indent.amount)}`, width, { size: 8, pad: 0 }) + 12;

  /* ---------------- Notes ---------------- */

  if (indent.notes) {
    const h = measure(indent.notes, width, { size: 8.5 }) + 10;
    if (y + h + 14 > bottom) {
      doc.addPage();
      y = MARGIN + STRIP_H;
    }
    caption("NOTES / PURPOSE");
    box(left, y, width, h);
    cellText(indent.notes, left, y + 5, width, { size: 8.5 });
    y += h + 12;
  }

  /* ---------------- Item photo ---------------- */

  const SIGN_H = 18 + 52;
  if (photo) {
    const room = bottom - y - SIGN_H - 40;
    const maxH = Math.min(220, room);
    if (maxH >= 80) {
      caption("ITEM PHOTO");
      try {
        doc.image(photo, left, y, { fit: [width * 0.5, maxH] });
        y += maxH + 12;
      } catch {
        /* unreadable image - carry on without it */
      }
    }
  }

  /* ---------------- Signatures ---------------- */

  const signW = width / 3;
  // Printed names under each heading; a long name wraps, and the box grows to
  // fit it rather than running into the signature line.
  const signNames = [indent.requestedBy, indent.approvedBy, ""].map((n) =>
    n ? `Name: ${n}` : "Name:"
  );
  const nameH = Math.max(...signNames.map((n) => measure(n, signW, { size: 8 })));
  const signH = Math.max(SIGN_H, 18 + 10 + nameH + 30);

  if (y + signH + 14 > bottom) {
    doc.addPage();
    y = MARGIN + STRIP_H;
  }
  caption("AUTHORISATION");
  box(left, y, width, signH);
  doc.rect(left + 1, y + 1, width - 2, 16).fill(SHADE);
  rule(left, y + 18, right, y + 18, 0.5);
  ["REQUESTED BY", "APPROVED BY", "RECEIVED BY (STORE)"].forEach((t, i) => {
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

  const stamp = [`Indent No. ${indent.indentNumber || DASH}`, companyName].join("  |  ");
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
