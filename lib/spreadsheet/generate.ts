import ExcelJS from "exceljs";
import type { Destination, LineItem, Source } from "@/lib/extraction/schema";
import type { SheetData } from "./types";

type Cell = string | number | boolean | Date | null;
type SourcedAny = { value: unknown; source?: Source | null; verified?: boolean } | null | undefined;

const HEADER_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F3A5F" } };
const INPUT_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFF5CC" } };
const RED: ExcelJS.Fill = { type: "pattern", pattern: "solid", bgColor: { argb: "FFF8CBAD" } };
const ORANGE: ExcelJS.Fill = { type: "pattern", pattern: "solid", bgColor: { argb: "FFFCE4B6" } };
const YELLOW: ExcelJS.Fill = { type: "pattern", pattern: "solid", bgColor: { argb: "FFFFF2A8" } };
const MONEY = '"$"#,##0.00;[Red]-"$"#,##0.00';
const PCT = "0.0%";

export const SHEET_NAMES = {
  overview: "Opportunity Overview",
  products: "Product Requirements",
  delivery: "Delivery and Shipping",
  compliance: "Compliance Checklist",
  suppliers: "Supplier Comparison",
  calculator: "Procurement Calculator",
  deadlines: "Deadline Tracker",
  execution: "Execution Checklist",
} as const;

const v = (f: SourcedAny): Cell => {
  if (!f || f.value === null || f.value === undefined) return null;
  return typeof f.value === "number" || typeof f.value === "boolean" ? f.value : String(f.value);
};
const yesNo = (f: SourcedAny): Cell => (f?.value === true ? "Yes" : f?.value === false ? "No" : null);
export const cite = (s: Source | null | undefined): string =>
  s ? `${s.document}${s.page ? `, p.${s.page}` : ""}${s.section ? `, ${s.section}` : ""}` : "";

function header(ws: ExcelJS.Worksheet, cols: { header: string; key: string; width: number }[]) {
  ws.columns = cols;
  const row = ws.getRow(1);
  row.font = { bold: true, color: { argb: "FFFFFFFF" } };
  row.fill = HEADER_FILL;
  row.alignment = { vertical: "middle", wrapText: true };
  row.height = 30;
  ws.views = [{ state: "frozen", ySplit: 1 }];
}

function finishTable(ws: ExcelJS.Worksheet, lastCol: number) {
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, ws.rowCount), column: lastCol } };
  ws.eachRow((r, i) => {
    if (i > 1) r.alignment = { vertical: "top", wrapText: true };
  });
}

const colLetter = (n: number) => {
  let s = "";
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};

/** Builds the 8-tab procurement workbook. Calculated values are Excel formulas, not pasted numbers. */
export async function buildWorkbook(d: SheetData): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Procurement Agent";
  wb.created = d.generatedAt;
  wb.calcProperties = { fullCalcOnLoad: true };

  const overview = wb.addWorksheet(SHEET_NAMES.overview);
  const products = wb.addWorksheet(SHEET_NAMES.products);
  const delivery = wb.addWorksheet(SHEET_NAMES.delivery);
  const compliance = wb.addWorksheet(SHEET_NAMES.compliance);
  const suppliers = wb.addWorksheet(SHEET_NAMES.suppliers);
  const calc = wb.addWorksheet(SHEET_NAMES.calculator);
  const deadlines = wb.addWorksheet(SHEET_NAMES.deadlines);
  const execution = wb.addWorksheet(SHEET_NAMES.execution);

  buildProducts(products, d.lineItems);
  buildDelivery(delivery, d.destinations);
  buildCompliance(compliance, d);
  const supplierRange = buildSuppliers(suppliers, d);
  const calcRefs = buildCalculator(calc, d, supplierRange);
  buildDeadlines(deadlines, d);
  buildExecution(execution, d);
  buildOverview(overview, d, calcRefs);
  return wb;
}

export async function workbookBuffer(d: SheetData): Promise<Buffer> {
  const wb = await buildWorkbook(d);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// --- Tab 1 -----------------------------------------------------------------
function buildOverview(ws: ExcelJS.Worksheet, d: SheetData, calc: CalcRefs) {
  ws.columns = [
    { header: "Field", key: "k", width: 32 },
    { header: "Value", key: "v", width: 90 },
  ];
  const h = ws.getRow(1);
  h.font = { bold: true, color: { argb: "FFFFFFFF" } };
  h.fill = HEADER_FILL;
  const o = d.opportunity;
  const s = d.score;
  const rows: [string, Cell | { formula: string }][] = [
    ["Solicitation number", o.solicitationNumber ?? "(none listed)"],
    ["SAM.gov notice ID", o.noticeId],
    ["Contract title", o.title],
    ["Agency", o.agency],
    ["Contracting office", o.office],
    ["Notice type", o.noticeType],
    ["Set-aside", o.setAside ?? "None"],
    ["NAICS / PSC", `${o.naics ?? "?"} / ${o.psc ?? "?"}`],
    ["Estimated contract value", o.estimatedValue ?? "Not provided by the government (not estimated)"],
    ["Response deadline", o.responseDeadline],
    ["Delivery deadline", o.deliveryDeadline],
    ["Delivery location", o.deliveryLocation],
    ["Opportunity score", s ? s.total : "Not scored yet"],
    ["Priority", s ? s.priority : "Not scored yet"],
    ...((s?.categories ?? []).map((c) => [`  ${c.label} (${Math.round(c.weight * 100)}%)`, c.score] as [string, Cell])),
    ["Eligibility gates failed", s?.gates.length ? s.gates.join("\n") : "None found"],
    ["Needs human review", d.needsHumanReview ? `YES: ${d.reviewReasons.join("; ")}` : "No"],
    ["Net profit (from calculator)", { formula: `IF(${calc.revenue}="","Enter bid price in calculator",${calc.netProfit})` }],
    ["Net margin (from calculator)", { formula: `IF(${calc.revenue}="","",${calc.netMargin})` }],
    ["Risk rating", s ? (s.categories.find((c) => c.key === "risk")!.score >= 70 ? "Low" : s.categories.find((c) => c.key === "risk")!.score >= 40 ? "Medium" : "High") : null],
    ["Current status", o.status],
    ["Contracting officer / contacts", o.contacts],
    ["How to submit", o.submission],
    ["Official SAM.gov link", o.samUrl],
    ["Spreadsheet generated", d.generatedAt.toISOString()],
  ];
  for (const [k, val] of rows) {
    const r = ws.addRow([k, null]);
    const c = r.getCell(2);
    if (val && typeof val === "object" && "formula" in val) c.value = { formula: val.formula };
    else c.value = val as Cell;
    r.alignment = { vertical: "top", wrapText: true };
    r.getCell(1).font = { bold: !k.startsWith("  ") };
  }
  const link = ws.getRow(rows.findIndex((r) => r[0] === "Official SAM.gov link") + 2).getCell(2);
  link.value = { text: o.samUrl, hyperlink: o.samUrl };
  const profitRow = rows.findIndex((r) => r[0].startsWith("Net profit")) + 2;
  ws.getCell(`B${profitRow}`).numFmt = MONEY;
  ws.getCell(`B${profitRow + 1}`).numFmt = PCT;
  const reviewRow = rows.findIndex((r) => r[0] === "Needs human review") + 2;
  ws.addConditionalFormatting({
    ref: `B${reviewRow}`,
    rules: [{ type: "containsText", operator: "containsText", text: "YES", style: { fill: RED }, priority: 1 }],
  });
}

// --- Tab 2 -----------------------------------------------------------------
export const PRODUCT_COLUMNS: { header: string; key: string; width: number; get?: (li: LineItem) => Cell }[] = [
  { header: "Line", key: "line", width: 8, get: (li) => v(li.line_no) },
  { header: "Product name", key: "name", width: 30, get: (li) => v(li.name) },
  { header: "Manufacturer", key: "mfr", width: 18, get: (li) => v(li.manufacturer) },
  { header: "Brand", key: "brand", width: 16, get: (li) => v(li.brand) },
  { header: "Model number", key: "model", width: 16, get: (li) => v(li.model_number) },
  { header: "SKU / part number", key: "part", width: 18, get: (li) => v(li.part_number) },
  { header: "NSN", key: "nsn", width: 18, get: (li) => v(li.nsn) },
  { header: "Description", key: "desc", width: 40, get: (li) => v(li.description) },
  { header: "Technical specifications", key: "spec", width: 40, get: (li) => v(li.specifications) },
  { header: "Dimensions", key: "dim", width: 16, get: (li) => v(li.dimensions) },
  { header: "Material", key: "mat", width: 14, get: (li) => v(li.material) },
  { header: "Color", key: "color", width: 12, get: (li) => v(li.color) },
  { header: "Size", key: "size", width: 12, get: (li) => v(li.size) },
  { header: "Weight", key: "weight", width: 12, get: (li) => v(li.weight) },
  { header: "Packaging requirements", key: "pack", width: 26, get: (li) => v(li.packaging) },
  { header: "Units per package", key: "upp", width: 11, get: (li) => v(li.units_per_package) },
  { header: "Quantity required", key: "qty", width: 11, get: (li) => v(li.quantity) },
  { header: "Unit of measure", key: "uom", width: 10, get: (li) => v(li.unit_of_measure) },
  { header: "Packages to buy", key: "pkgs", width: 11 },
  { header: "Overage units", key: "over", width: 10 },
  { header: "Brand requirement", key: "brandreq", width: 18, get: (li) => v(li.brand_requirement) },
  { header: "Substitutions allowed", key: "subs", width: 12, get: (li) => yesNo(li.substitutions_allowed) },
  { header: "Acceptable alternatives", key: "alts", width: 24, get: (li) => v(li.acceptable_alternatives) },
  { header: "Quality standards", key: "qual", width: 22, get: (li) => v(li.quality_standards) },
  { header: "Shelf life / expiration", key: "shelf", width: 16, get: (li) => v(li.shelf_life) },
  { header: "Country of origin", key: "coo", width: 16, get: (li) => v(li.country_of_origin) },
  { header: "Can split between suppliers", key: "split", width: 12, get: (li) => yesNo(li.split_between_suppliers_allowed) },
  { header: "Destinations", key: "dest", width: 18, get: (li) => li.destination_labels.join(", ") || null },
  { header: "Needs verification", key: "verify", width: 30, get: (li) => li.needs_verification.join("; ") || null },
  { header: "Source (document, page)", key: "src", width: 30, get: (li) => cite(li.quantity?.source ?? li.name?.source) },
  { header: "Source quote", key: "quote", width: 40, get: (li) => li.quantity?.source?.quote ?? li.name?.source?.quote ?? null },
  { header: "Unverified fields", key: "unverified", width: 24, get: (li) => unverifiedFields(li) },
];

function unverifiedFields(obj: object): string | null {
  const bad = Object.entries(obj)
    .filter(([, val]) => val && typeof val === "object" && !Array.isArray(val) && "value" in val && (val as SourcedAny)?.value != null && (val as SourcedAny)?.verified === false)
    .map(([k]) => k.replace(/_/g, " "));
  return bad.length ? bad.join(", ") : null;
}

function buildProducts(ws: ExcelJS.Worksheet, items: LineItem[]) {
  header(ws, PRODUCT_COLUMNS);
  const col = (key: string) => colLetter(PRODUCT_COLUMNS.findIndex((c) => c.key === key) + 1);
  const [UPP, QTY, PKGS, OVER, UOM, NAME, UNVER] = ["upp", "qty", "pkgs", "over", "uom", "name", "unverified"].map(col);
  items.forEach((li, i) => {
    const r = i + 2;
    const row = ws.addRow(PRODUCT_COLUMNS.map((c) => (c.get ? c.get(li) : null)));
    row.getCell(PKGS).value = { formula: `IF(AND(ISNUMBER(${UPP}${r}),${UPP}${r}>0,ISNUMBER(${QTY}${r})),ROUNDUP(${QTY}${r}/${UPP}${r},0),"")` };
    row.getCell(OVER).value = { formula: `IF(ISNUMBER(${PKGS}${r}),${PKGS}${r}*${UPP}${r}-${QTY}${r},"")` };
  });
  if (!items.length) ws.addRow(["", "No line items extracted yet. See the solicitation documents."]);
  const last = Math.max(2, ws.rowCount);
  ws.addConditionalFormatting({
    ref: `${QTY}2:${QTY}${last}`,
    rules: [{ type: "expression", formulae: [`AND($${NAME}2<>"",ISBLANK(${QTY}2))`], style: { fill: RED }, priority: 1 }],
  });
  ws.addConditionalFormatting({
    ref: `${UOM}2:${UOM}${last}`,
    rules: [{ type: "expression", formulae: [`AND($${NAME}2<>"",ISBLANK(${UOM}2))`], style: { fill: ORANGE }, priority: 2 }],
  });
  ws.addConditionalFormatting({
    ref: `A2:${col("unverified")}${last}`,
    rules: [{ type: "expression", formulae: [`$${UNVER}2<>""`], style: { fill: YELLOW }, priority: 3 }],
  });
  finishTable(ws, PRODUCT_COLUMNS.length);
}

// --- Tab 3 -----------------------------------------------------------------
const DEST_FIELDS: [string, keyof Destination, number][] = [
  ["Exact address (verbatim)", "address_verbatim", 40],
  ["Building", "building", 12],
  ["Street", "street", 24],
  ["City", "city", 14],
  ["State", "state", 8],
  ["ZIP", "zip", 10],
  ["Delivery contact", "delivery_contact", 22],
  ["Receiving department", "receiving_department", 18],
  ["Delivery hours", "delivery_hours", 16],
  ["Required delivery date", "required_delivery_date", 14],
  ["Delivery window", "delivery_window", 16],
  ["Partial deliveries allowed", "partial_deliveries_allowed", 12],
  ["Shipping method", "shipping_method", 16],
  ["FOB", "fob", 12],
  ["Freight requirements", "freight_requirements", 22],
  ["Packaging and labeling", "packaging_and_labeling", 26],
  ["Palletization", "palletization", 18],
  ["Special handling", "special_handling", 18],
  ["Delivery appointment", "appointment_required", 16],
  ["Inspection and acceptance", "inspection_and_acceptance", 22],
];

function buildDelivery(ws: ExcelJS.Worksheet, dests: Destination[]) {
  const cols = [
    { header: "Destination", key: "label", width: 16 },
    ...DEST_FIELDS.map(([h, k, w]) => ({ header: h, key: String(k), width: w })),
    { header: "Line items", key: "lines", width: 14 },
    { header: "Address source", key: "src", width: 26 },
    { header: "Address verified against document", key: "ver", width: 14 },
  ];
  header(ws, cols);
  for (const dst of dests) {
    const row = ws.addRow([
      dst.label,
      ...DEST_FIELDS.map(([, k]) => {
        const f = dst[k] as SourcedAny;
        return typeof f?.value === "boolean" ? yesNo(f) : v(f);
      }),
      dst.line_item_refs.join(", ") || "All",
      cite(dst.address_verbatim?.source),
      dst.address_verbatim?.verified === true ? "Yes" : "NO - CHECK",
    ]);
    row.alignment = { vertical: "top", wrapText: true };
  }
  if (!dests.length) ws.addRow(["", "No delivery destination extracted yet. Do not ship until confirmed."]);
  const verCol = colLetter(cols.length);
  const addrCol = "B";
  const last = Math.max(2, ws.rowCount);
  ws.addConditionalFormatting({
    ref: `${verCol}2:${verCol}${last}`,
    rules: [{ type: "containsText", operator: "containsText", text: "NO", style: { fill: RED }, priority: 1 }],
  });
  ws.addConditionalFormatting({
    ref: `${addrCol}2:${addrCol}${last}`,
    rules: [{ type: "expression", formulae: [`AND($A2<>"",ISBLANK(${addrCol}2))`], style: { fill: RED }, priority: 2 }],
  });
  finishTable(ws, cols.length);
}

// --- Tab 4 -----------------------------------------------------------------
function buildCompliance(ws: ExcelJS.Worksheet, d: SheetData) {
  header(ws, [
    { header: "Category", key: "cat", width: 18 },
    { header: "Requirement", key: "req", width: 60 },
    { header: "Classification", key: "cls", width: 14 },
    { header: "Clause", key: "clause", width: 16 },
    { header: "Needs professional / CO review", key: "prof", width: 14 },
    { header: "Status", key: "status", width: 12 },
    { header: "Source", key: "src", width: 30 },
    { header: "Notes", key: "notes", width: 30 },
  ]);
  for (const r of d.requirements) {
    ws.addRow([r.category, r.text, r.classification, r.clause, r.professionalReview ? "Yes" : "No", r.status, r.source, ""]);
  }
  if (!d.requirements.length) ws.addRow(["", "No compliance requirements extracted yet."]);
  const last = Math.max(2, ws.rowCount);
  (ws as unknown as { dataValidations: { add: (ref: string, v: object) => void } }).dataValidations.add(`F2:F${last + 50}`, {
    type: "list",
    allowBlank: true,
    formulae: ['"Open,In progress,Done,N/A"'],
  });
  ws.addConditionalFormatting({
    ref: `A2:H${last}`,
    rules: [
      { type: "expression", formulae: [`AND($C2="mandatory",$F2<>"Done",$F2<>"N/A")`], style: { fill: ORANGE }, priority: 1 },
      { type: "expression", formulae: [`$C2="unclear"`], style: { fill: YELLOW }, priority: 2 },
    ],
  });
  finishTable(ws, 8);
}

// --- Tab 5 -----------------------------------------------------------------
interface SupplierRange {
  first: number;
  last: number;
  productCol: string;
  shippingCol: string;
  selectedCol: string;
}

function buildSuppliers(ws: ExcelJS.Worksheet, d: SheetData): SupplierRange {
  const cols = [
    { header: "Line", key: "line", width: 8 },
    { header: "Product", key: "product", width: 28 },
    { header: "Supplier", key: "supplier", width: 24 },
    { header: "Email", key: "email", width: 24 },
    { header: "Phone", key: "phone", width: 14 },
    { header: "Website", key: "web", width: 24 },
    { header: "Product cost (full qty)", key: "cost", width: 14 },
    { header: "Shipping", key: "ship", width: 12 },
    { header: "Total delivered", key: "total", width: 14 },
    { header: "Lead time (days)", key: "lead", width: 10 },
    { header: "Minimum order", key: "moq", width: 10 },
    { header: "Payment terms", key: "terms", width: 14 },
    { header: "Quote expires", key: "exp", width: 12 },
    { header: "Status", key: "status", width: 14 },
    { header: "Source", key: "src", width: 22 },
    { header: "Use this quote (Y)", key: "sel", width: 10 },
  ];
  header(ws, cols);
  const rows = d.quotes.length
    ? d.quotes
    : d.lineItems.map((li) => ({
        lineNo: String(v(li.line_no) ?? ""),
        product: String(v(li.name) ?? ""),
        supplier: "",
        email: null,
        phone: null,
        website: null,
        productCents: null,
        shippingCents: null,
        leadDays: null,
        moq: null,
        terms: null,
        expiresOn: null,
        status: "Needs supplier quote",
        source: "",
        selected: false,
      }));
  rows.forEach((q, i) => {
    const r = i + 2;
    const row = ws.addRow([
      q.lineNo,
      q.product,
      q.supplier,
      q.email,
      q.phone,
      q.website,
      q.productCents === null ? null : q.productCents / 100,
      q.shippingCents === null ? null : q.shippingCents / 100,
      null,
      q.leadDays,
      q.moq,
      q.terms,
      q.expiresOn,
      q.status,
      q.source,
      q.selected ? "Y" : "",
    ]);
    row.getCell(9).value = { formula: `IF(AND(G${r}="",H${r}=""),"",N(G${r})+N(H${r}))` };
    for (const c of [7, 8, 9]) row.getCell(c).numFmt = MONEY;
    for (const c of [7, 8]) row.getCell(c).fill = INPUT_FILL;
  });
  const last = Math.max(2, ws.rowCount);
  ws.addConditionalFormatting({
    ref: `G2:G${last}`,
    rules: [{ type: "expression", formulae: [`AND($B2<>"",ISBLANK(G2))`], style: { fill: YELLOW }, priority: 1 }],
  });
  ws.addConditionalFormatting({
    ref: `M2:M${last}`,
    rules: [{ type: "expression", formulae: [`AND(ISNUMBER(M2),M2<TODAY())`], style: { fill: RED }, priority: 2 }],
  });
  finishTable(ws, cols.length);
  return { first: 2, last, productCol: "G", shippingCol: "H", selectedCol: "P" };
}

// --- Tab 6 -----------------------------------------------------------------
interface CalcRefs {
  revenue: string;
  netProfit: string;
  netMargin: string;
}

function buildCalculator(ws: ExcelJS.Worksheet, d: SheetData, sup: SupplierRange): CalcRefs {
  ws.columns = [
    { header: "Item", key: "a", width: 44 },
    { header: "Amount", key: "b", width: 18 },
    { header: "How it is calculated", key: "c", width: 70 },
  ];
  const h = ws.getRow(1);
  h.font = { bold: true, color: { argb: "FFFFFFFF" } };
  h.fill = HEADER_FILL;
  const S = `'${SHEET_NAMES.suppliers}'`;
  const range = (col: string) => `${S}!$${col}$${sup.first}:$${col}$${sup.last}`;
  const c = d.costs;
  const money = (cents: number) => cents / 100;

  const put = (row: number, label: string, value: Cell | { formula: string }, note: string, fmt = MONEY, input = false) => {
    ws.getCell(`A${row}`).value = label;
    const cell = ws.getCell(`B${row}`);
    cell.value = value as ExcelJS.CellValue;
    cell.numFmt = fmt;
    if (input) cell.fill = INPUT_FILL;
    ws.getCell(`C${row}`).value = note;
  };
  ws.getCell("A2").value = "Yellow cells are inputs. Everything else is a formula.";
  ws.getCell("A2").font = { italic: true };

  put(4, "Government revenue / your bid price", c.revenueCents === null ? null : money(c.revenueCents), "Enter the price you will bid, or the award value. Left blank if unknown: never invented.", MONEY, true);
  put(5, "Product purchasing cost", { formula: `SUMIFS(${range(sup.productCol)},${range(sup.selectedCol)},"Y")+B21` }, "Sum of selected quotes (Y in Supplier Comparison) plus manual product cost below.");
  put(6, "Supplier shipping", { formula: `SUMIFS(${range(sup.shippingCol)},${range(sup.selectedCol)},"Y")+B22` }, "Sum of shipping on selected quotes plus manual shipping below.");
  put(7, "Freight and logistics to the government", money(c.freightCents), "Input.", MONEY, true);
  put(8, "Packaging", money(c.packagingCents), "Input.", MONEY, true);
  put(9, "Insurance", money(c.insuranceCents), "Input.", MONEY, true);
  put(10, "Administrative costs", money(c.adminCents), "Input (registration, postage, card fees...).", MONEY, true);
  put(11, "Subcontracting", money(c.subcontractCents), "Input.", MONEY, true);
  put(12, "Other fulfillment expenses", money(c.otherCents), "Input.", MONEY, true);
  put(13, "Contingency reserve %", c.contingencyPct, "Input. Added on top of all costs.", PCT, true);
  put(14, "Direct cost", { formula: "B5+B6+B7+B8" }, "Product + supplier shipping + freight + packaging.");
  put(15, "Overhead", { formula: "B9+B10+B11+B12" }, "Insurance + admin + subcontracting + other.");
  put(16, "Contingency", { formula: "ROUND((B14+B15)*B13,2)" }, "(Direct + overhead) x contingency %.");
  put(17, "TOTAL COST (break-even price)", { formula: "B14+B15+B16" }, "Bidding below this loses money.");
  put(18, "Gross profit", { formula: 'IF(B4="","",B4-B14)' }, "Revenue - direct cost.");
  put(19, "Net profit", { formula: 'IF(B4="","",B4-B17)' }, "Revenue - total cost.");
  put(20, "Net margin", { formula: 'IF(OR(B4="",B4=0),"",B19/B4)' }, "Net profit / revenue.", PCT);
  put(21, "Manual product cost (when no quote rows are selected)", money(c.productCents), "Input.", MONEY, true);
  put(22, "Manual supplier shipping", money(c.supplierShippingCents), "Input.", MONEY, true);
  put(23, "Gross margin", { formula: 'IF(OR(B4="",B4=0),"",B18/B4)' }, "Gross profit / revenue.", PCT);
  ws.getCell("A17").font = { bold: true };
  ws.getCell("A19").font = { bold: true };

  ws.getCell("A25").value = "Margin targets";
  ws.getCell("A25").font = { bold: true };
  const t = ws.getRow(26);
  t.values = ["Target net margin", "Minimum bid price", "Max product cost at this bid", "Max supplier shipping at this bid"];
  t.font = { bold: true };
  [0.1, 0.15, 0.2, 0.25].forEach((m, i) => {
    const r = 27 + i;
    ws.getCell(`A${r}`).value = m;
    ws.getCell(`A${r}`).numFmt = PCT;
    ws.getCell(`B${r}`).value = { formula: `ROUNDUP(B17/(1-A${r}),2)` };
    ws.getCell(`B${r}`).numFmt = MONEY;
    // With revenue known: most we can pay for product / shipping and still hit the margin.
    ws.getCell(`C${r}`).value = { formula: `IF(B$4="","",B$4*(1-A${r})/(1+B$13)-(B6+B7+B8+B15))` };
    ws.getCell(`C${r}`).numFmt = MONEY;
    ws.getCell(`D${r}`).value = { formula: `IF(B$4="","",B$4*(1-A${r})/(1+B$13)-(B5+B7+B8+B15))` };
    ws.getCell(`D${r}`).numFmt = MONEY;
  });
  ws.getColumn(4).width = 30;

  ws.getCell("A32").value = "Scenarios";
  ws.getCell("A32").font = { bold: true };
  const sh = ws.getRow(33);
  sh.values = ["Scenario", "Total cost", "Net profit", "Net margin"];
  sh.font = { bold: true };
  const scen: [string, number, number][] = [
    ["Conservative (costs +15%, contingency +5 pts)", 1.15, 0.05],
    ["Moderate (as entered)", 1, 0],
    ["Optimistic (costs -5%)", 0.95, 0],
  ];
  scen.forEach(([name, mult, add], i) => {
    const r = 34 + i;
    ws.getCell(`A${r}`).value = name;
    ws.getCell(`B${r}`).value = { formula: `ROUND((B14+B15)*${mult}*(1+B13+${add}),2)` };
    ws.getCell(`C${r}`).value = { formula: `IF(B$4="","",B$4-B${r})` };
    ws.getCell(`D${r}`).value = { formula: `IF(OR(B$4="",B$4=0),"",C${r}/B$4)` };
    ws.getCell(`B${r}`).numFmt = MONEY;
    ws.getCell(`C${r}`).numFmt = MONEY;
    ws.getCell(`D${r}`).numFmt = PCT;
  });

  ws.addConditionalFormatting({
    ref: "B20 D34:D36",
    rules: [
      { type: "expression", formulae: ['AND(ISNUMBER(B20),B20<0.1)'], style: { fill: RED }, priority: 1 },
      { type: "expression", formulae: ['AND(ISNUMBER(B20),B20<0.15)'], style: { fill: YELLOW }, priority: 2 },
    ],
  });
  ws.addConditionalFormatting({
    ref: "B4",
    rules: [{ type: "expression", formulae: ['ISBLANK(B4)'], style: { fill: ORANGE }, priority: 3 }],
  });
  const C = `'${SHEET_NAMES.calculator}'`;
  return { revenue: `${C}!B4`, netProfit: `${C}!B19`, netMargin: `${C}!B20` };
}

// --- Tab 7 -----------------------------------------------------------------
function buildDeadlines(ws: ExcelJS.Worksheet, d: SheetData) {
  header(ws, [
    { header: "Deadline", key: "label", width: 40 },
    { header: "Type", key: "kind", width: 22 },
    { header: "Due (solicitation's timezone)", key: "disp", width: 32 },
    { header: "Due (UTC, for sorting)", key: "utc", width: 20 },
    { header: "Official or internal", key: "off", width: 12 },
    { header: "Status", key: "status", width: 12 },
    { header: "Days left", key: "left", width: 10 },
    { header: "Problems / assumptions", key: "prob", width: 50 },
    { header: "Source", key: "src", width: 26 },
  ]);
  const sorted = [...d.deadlines].sort((a, b) => (a.dueUtc?.getTime() ?? Infinity) - (b.dueUtc?.getTime() ?? Infinity));
  sorted.forEach((dl, i) => {
    const r = i + 2;
    const row = ws.addRow([dl.label, dl.kind, dl.dueDisplay, dl.dueUtc, dl.official ? "Official" : "Internal", dl.status, null, dl.problems.join("\n") || null, dl.source]);
    row.getCell(4).numFmt = "yyyy-mm-dd hh:mm";
    // NOW() is local to the machine opening the file; UTC column keeps the comparison approximately right.
    row.getCell(7).value = { formula: `IF(OR(D${r}="",F${r}="Done"),"",ROUND(D${r}-NOW(),1))` };
  });
  const last = Math.max(2, ws.rowCount);
  (ws as unknown as { dataValidations: { add: (ref: string, v: object) => void } }).dataValidations.add(`F2:F${last + 20}`, {
    type: "list",
    allowBlank: true,
    formulae: ['"Open,Done,Missed"'],
  });
  ws.addConditionalFormatting({
    ref: `A2:I${last}`,
    rules: [
      { type: "expression", formulae: [`AND(ISNUMBER($G2),$G2<0)`], style: { fill: RED }, priority: 1 },
      { type: "expression", formulae: [`AND(ISNUMBER($G2),$G2<3)`], style: { fill: ORANGE }, priority: 2 },
      { type: "expression", formulae: [`AND(ISNUMBER($G2),$G2<14)`], style: { fill: YELLOW }, priority: 3 },
      { type: "expression", formulae: [`$H2<>""`], style: { font: { color: { argb: "FFC00000" } } }, priority: 4 },
    ],
  });
  finishTable(ws, 9);
}

// --- Tab 8 -----------------------------------------------------------------
export const EXECUTION_STEPS: [string, string, string | null][] = [
  ["Opportunity found on SAM.gov", "System", null],
  ["All solicitation documents and amendments downloaded", "System", null],
  ["Requirements extracted and verified against documents", "System + Owner", null],
  ["Eligibility confirmed (SAM registration, set-aside, CAGE, PIEE)", "Owner", "compliance_review"],
  ["Go / no-go decision", "Owner", "pricing_decision"],
  ["Questions sent to contracting officer (if any)", "Owner", "questions"],
  ["Site visit / pre-bid meeting attended (if any)", "Owner", "site_visit"],
  ["Suppliers identified for every line item", "System + Owner", "supplier_quotes_requested"],
  ["Supplier quote requests approved and sent", "Owner", "supplier_quotes_requested"],
  ["Supplier quotes received and compared", "System + Owner", "supplier_quotes_due"],
  ["Final pricing decided", "Owner", "pricing_decision"],
  ["Required forms and representations completed", "Owner", "compliance_review"],
  ["Final compliance review", "Owner", "compliance_review"],
  ["Bid package approved", "Owner", "submission_prep"],
  ["Bid submitted", "Owner", "bid_submission"],
  ["Receipt of bid confirmed by the government", "Owner", "bid_submission"],
  ["Award received", "Government", null],
  ["Supplier order approved and placed", "Owner", "supplier_order"],
  ["Shipment tracked; labels and packing slips include contract number", "Owner", "shipping"],
  ["Delivery confirmed and accepted by the government", "Owner", "delivery"],
  ["Invoice submitted (WAWF/PIEE or IPP)", "Owner", null],
  ["Payment received", "Owner", null],
];

function buildExecution(ws: ExcelJS.Worksheet, d: SheetData) {
  header(ws, [
    { header: "#", key: "n", width: 5 },
    { header: "Step", key: "step", width: 60 },
    { header: "Status", key: "status", width: 12 },
    { header: "Responsible", key: "who", width: 16 },
    { header: "Deadline", key: "due", width: 20 },
    { header: "Notes", key: "notes", width: 40 },
    { header: "Completed on", key: "done", width: 14 },
  ]);
  const byKind = new Map(d.deadlines.map((x) => [x.kind, x]));
  EXECUTION_STEPS.forEach(([step, who, kind], i) => {
    const dl = kind ? byKind.get(kind) : undefined;
    const status = i < 2 ? "Done" : "Open";
    const row = ws.addRow([i + 1, step, status, who, dl?.dueUtc ?? null, dl?.problems.join("; ") || null, null]);
    row.getCell(5).numFmt = "yyyy-mm-dd hh:mm";
    row.getCell(7).numFmt = "yyyy-mm-dd";
  });
  const last = ws.rowCount;
  (ws as unknown as { dataValidations: { add: (ref: string, v: object) => void } }).dataValidations.add(`C2:C${last}`, {
    type: "list",
    allowBlank: true,
    formulae: ['"Open,In progress,Done,N/A,Blocked"'],
  });
  ws.addConditionalFormatting({
    ref: `A2:G${last}`,
    rules: [
      { type: "expression", formulae: [`AND(ISNUMBER($E2),$E2<NOW(),$C2<>"Done",$C2<>"N/A")`], style: { fill: RED }, priority: 1 },
      { type: "expression", formulae: [`$C2="Blocked"`], style: { fill: ORANGE }, priority: 2 },
    ],
  });
  finishTable(ws, 7);
}
