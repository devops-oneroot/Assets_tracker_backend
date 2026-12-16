import ExcelJS from "exceljs";
import type { IndentApi } from "../models/Indent";

const DATE_FMT = "dd/mm/yyyy";
const MONEY_FMT = "#,##0.00";

interface ColumnSpec {
  header: string;
  width: number;
  value: (p: IndentApi) => string | number | Date | null;
  format?: string;
}

const COLUMNS: ColumnSpec[] = [
  { header: "Indent No", width: 16, value: (p) => p.indentNumber },
  { header: "Entity", width: 9, value: (p) => p.entity },
  { header: "Date", width: 13, value: (p) => p.date, format: DATE_FMT },
  { header: "Status", width: 12, value: (p) => p.status },
  { header: "Department", width: 18, value: (p) => p.department },
  { header: "Requested By", width: 20, value: (p) => p.requestedBy },
  { header: "Approved By", width: 24, value: (p) => p.approvedBy },
  { header: "Items", width: 40, value: (p) => p.items.map((i) => i.name).join(", ") },
  { header: "Item Count", width: 11, value: (p) => p.items.length },
  { header: "Amount", width: 15, value: (p) => p.amount, format: MONEY_FMT },
  { header: "Notes", width: 40, value: (p) => p.notes },
  { header: "Photo", width: 10, value: (p) => (p.photo ? "Yes" : "") },
  { header: "Attachments", width: 12, value: (p) => p.attachments.length },
  { header: "Created", width: 13, value: (p) => p.createdAt, format: DATE_FMT },
];

const LINE_COLUMNS: { header: string; width: number; format?: string }[] = [
  { header: "Indent No", width: 16 },
  { header: "Entity", width: 9 },
  { header: "Date", width: 13, format: DATE_FMT },
  { header: "Department", width: 18 },
  { header: "Status", width: 12 },
  { header: "S.No", width: 7 },
  { header: "Item", width: 34 },
  { header: "Qty", width: 9 },
  { header: "Price / Unit", width: 14, format: MONEY_FMT },
  { header: "Amount", width: 15, format: MONEY_FMT },
];

/** Green header row and zebra striping, as on the PO export. */
function styleSheet(sheet: ExcelJS.Worksheet, rows: number): void {
  const header = sheet.getRow(1);
  header.height = 22;
  header.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF166534" } };
    cell.alignment = { vertical: "middle", horizontal: "left" };
    cell.border = { bottom: { style: "thin", color: { argb: "FF14532D" } } };
  });
  for (let r = 3; r <= rows + 1; r += 2) {
    sheet.getRow(r).eachCell((cell) => {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF3F8F4" } };
    });
  }
}

/** The .xlsx export of the indent register - same look as the PO export. */
export async function buildIndentWorkbook(indents: IndentApi[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "AssetTrack";
  workbook.created = new Date();

  const sheet = workbook.addWorksheet("Indents", { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = COLUMNS.map((c) => ({ header: c.header, width: c.width }));
  for (const p of indents) sheet.addRow(COLUMNS.map((c) => c.value(p)));
  COLUMNS.forEach((spec, i) => {
    if (spec.format) sheet.getColumn(i + 1).numFmt = spec.format;
  });

  styleSheet(sheet, indents.length);

  // A total under the Amount column, so the sheet answers "how much" on its own.
  if (indents.length) {
    const amountCol = COLUMNS.findIndex((c) => c.header === "Amount") + 1;
    const total = sheet.addRow([]);
    total.getCell(amountCol - 1).value = "Total";
    total.getCell(amountCol).value = {
      formula: `SUM(${sheet.getColumn(amountCol).letter}2:${sheet.getColumn(amountCol).letter}${indents.length + 1})`,
    };
    total.font = { bold: true };
  }

  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, indents.length + 1), column: COLUMNS.length },
  };

  // One row per item, so spend can be sliced by what was actually bought.
  const lines = workbook.addWorksheet("Line Items", { views: [{ state: "frozen", ySplit: 1 }] });
  lines.columns = LINE_COLUMNS.map((c) => ({ header: c.header, width: c.width }));
  let lineCount = 0;
  for (const p of indents) {
    p.items.forEach((item, i) => {
      lines.addRow([
        p.indentNumber,
        p.entity,
        p.date,
        p.department,
        p.status,
        i + 1,
        item.name,
        item.quantity,
        item.unitPrice,
        item.amount,
      ]);
      lineCount += 1;
    });
  }
  LINE_COLUMNS.forEach((spec, i) => {
    if (spec.format) lines.getColumn(i + 1).numFmt = spec.format;
  });
  styleSheet(lines, lineCount);
  lines.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, lineCount + 1), column: LINE_COLUMNS.length },
  };

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}
