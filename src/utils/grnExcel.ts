import ExcelJS from "exceljs";
import type { GoodsReceiptApi } from "../models/GoodsReceipt";

const DATE_FMT = "dd/mm/yyyy";
const MONEY_FMT = "#,##0.00";

interface ColumnSpec {
  header: string;
  width: number;
  value: (g: GoodsReceiptApi) => string | number | Date | null;
  format?: string;
}

const COLUMNS: ColumnSpec[] = [
  { header: "GRN No", width: 16, value: (g) => g.grnNumber },
  { header: "Entity", width: 9, value: (g) => g.entity },
  { header: "Received On", width: 13, value: (g) => g.date, format: DATE_FMT },
  { header: "PO No", width: 16, value: (g) => g.poNumber },
  { header: "PO Date", width: 13, value: (g) => g.poDate, format: DATE_FMT },
  { header: "Supplier", width: 28, value: (g) => g.supplierName },
  { header: "Vendor Code", width: 14, value: (g) => g.vendorCode },
  { header: "Invoice No", width: 16, value: (g) => g.invoiceNumber },
  { header: "Invoice Date", width: 13, value: (g) => g.invoiceDate, format: DATE_FMT },
  { header: "Challan No", width: 14, value: (g) => g.challanNumber },
  { header: "Vehicle No", width: 13, value: (g) => g.vehicleNumber },
  { header: "Received By", width: 18, value: (g) => g.receivedBy },
  { header: "Inspected By", width: 18, value: (g) => g.inspectedBy },
  { header: "Lines", width: 8, value: (g) => g.totals.lineCount },
  { header: "Received Qty", width: 12, value: (g) => g.totals.receivedQty },
  { header: "Rejected Qty", width: 12, value: (g) => g.totals.rejectedQty },
  { header: "Accepted Qty", width: 12, value: (g) => g.totals.acceptedQty },
  { header: "Accepted Value", width: 15, value: (g) => g.totals.acceptedValue, format: MONEY_FMT },
  { header: "Attachments", width: 12, value: (g) => g.attachments.length },
  { header: "Notes", width: 36, value: (g) => g.notes },
];

const LINE_COLUMNS: { header: string; width: number; format?: string }[] = [
  { header: "GRN No", width: 16 },
  { header: "Entity", width: 9 },
  { header: "Received On", width: 13, format: DATE_FMT },
  { header: "PO No", width: 16 },
  { header: "Supplier", width: 26 },
  { header: "S.No", width: 7 },
  { header: "Item", width: 32 },
  { header: "Unit", width: 8 },
  { header: "Ordered", width: 10 },
  { header: "Received", width: 10 },
  { header: "Rejected", width: 10 },
  { header: "Accepted", width: 10 },
  { header: "Rate", width: 12, format: MONEY_FMT },
  { header: "Accepted Value", width: 15, format: MONEY_FMT },
  { header: "Remarks", width: 30 },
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

/** The .xlsx export: one sheet of GRNs, one of every line received. */
export async function buildGrnWorkbook(grns: GoodsReceiptApi[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "AssetTrack";
  workbook.created = new Date();

  const sheet = workbook.addWorksheet("GRNs", { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = COLUMNS.map((c) => ({ header: c.header, width: c.width }));
  for (const g of grns) sheet.addRow(COLUMNS.map((c) => c.value(g)));
  COLUMNS.forEach((spec, i) => {
    if (spec.format) sheet.getColumn(i + 1).numFmt = spec.format;
  });
  styleSheet(sheet, grns.length);
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, grns.length + 1), column: COLUMNS.length },
  };

  const lines = workbook.addWorksheet("Line Items", { views: [{ state: "frozen", ySplit: 1 }] });
  lines.columns = LINE_COLUMNS.map((c) => ({ header: c.header, width: c.width }));
  let lineCount = 0;
  for (const g of grns) {
    for (const i of g.items) {
      lines.addRow([
        g.grnNumber,
        g.entity,
        g.date,
        g.poNumber,
        g.supplierName,
        i.label,
        i.name,
        i.unit,
        i.orderedQty,
        i.receivedQty,
        i.rejectedQty,
        i.acceptedQty,
        i.price,
        i.acceptedValue,
        i.remarks,
      ]);
      lineCount += 1;
    }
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
