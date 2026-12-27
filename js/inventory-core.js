// InventoryIQ — pure inventory-planning core.
// No DOM, no network, no dependencies: unit-testable in Node, runnable from file://.
//
// Honest technique note: this is classical forecasting — a moving-average /
// linear-trend blend, an optional weekly seasonal-naive forecast, and the
// textbook safety-stock formula. There is no machine learning and no LLM here.

export const SERVICE_LEVEL_Z = Object.freeze({
  90: 1.2816,
  95: 1.6449,
  99: 2.3263,
});

export const DEAD_STOCK_COVER_DAYS = 180;

// ---------------------------------------------------------------------------
// Small numeric helpers
// ---------------------------------------------------------------------------

export function mean(values) {
  if (!values.length) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/** Population standard deviation (σ of the observed demand history). */
export function stdDev(values) {
  if (values.length < 2) return 0;
  const m = mean(values);
  return Math.sqrt(mean(values.map((v) => (v - m) ** 2)));
}

export function movingAverage(values, window = 14) {
  if (!values.length) return 0;
  return mean(values.slice(-Math.max(1, window)));
}

/** Ordinary least-squares fit y = intercept + slope·x over x = 0..n-1. */
export function linearTrend(values) {
  const n = values.length;
  if (n === 0) return { slope: 0, intercept: 0 };
  if (n === 1) return { slope: 0, intercept: values[0] };
  const xMean = (n - 1) / 2;
  const yMean = mean(values);
  let num = 0;
  let den = 0;
  values.forEach((y, x) => {
    num += (x - xMean) * (y - yMean);
    den += (x - xMean) ** 2;
  });
  const slope = den === 0 ? 0 : num / den;
  return { slope, intercept: yMean - slope * xMean };
}

// ---------------------------------------------------------------------------
// Forecasting (classical — see header note)
// ---------------------------------------------------------------------------

/**
 * Forecast daily demand for the next `horizon` days.
 * Default: 50/50 blend of the 14-day moving average and the linear-trend
 * extrapolation (clamped at zero — demand cannot be negative).
 * With `seasonalNaive`, repeats the last 7 observed days cyclically
 * (weekly seasonality-naive); falls back to the blend with < 7 days history.
 */
export function forecastDemand(values, horizon, { seasonalNaive = false } = {}) {
  const h = Math.max(0, Math.floor(horizon) || 0);
  if (!values.length) return Array(h).fill(0);

  if (seasonalNaive && values.length >= 7) {
    const lastWeek = values.slice(-7);
    return Array.from({ length: h }, (_, i) => Math.max(0, lastWeek[i % 7]));
  }

  const ma = movingAverage(values, 14);
  const { slope, intercept } = linearTrend(values);
  const n = values.length;
  return Array.from({ length: h }, (_, i) => {
    const trendValue = Math.max(0, intercept + slope * (n + i));
    return 0.5 * ma + 0.5 * trendValue;
  });
}

// ---------------------------------------------------------------------------
// Safety stock / reorder point (textbook formulas)
// ---------------------------------------------------------------------------

export function zForServiceLevel(serviceLevel) {
  const key = serviceLevel <= 1 ? Math.round(serviceLevel * 100) : Math.round(serviceLevel);
  const z = SERVICE_LEVEL_Z[key];
  if (z === undefined) {
    throw new RangeError(`Unsupported service level: ${serviceLevel}. Use 90, 95 or 99.`);
  }
  return z;
}

/** safety stock = z × σ_daily × √leadTimeDays */
export function safetyStock(sigmaDaily, leadTimeDays, serviceLevel = 95) {
  return zForServiceLevel(serviceLevel) * Math.max(0, sigmaDaily) * Math.sqrt(Math.max(0, leadTimeDays));
}

/** reorder point = avg daily demand × lead time + safety stock */
export function reorderPoint(avgDailyDemand, leadTimeDays, safety) {
  return avgDailyDemand * leadTimeDays + safety;
}

// ---------------------------------------------------------------------------
// CSV parsing (tolerant, quoted fields) + inventory schema
// ---------------------------------------------------------------------------

const HEADER_ALIASES = {
  sku: ['sku', 'item', 'product', 'product_sku', 'item_code'],
  date: ['date', 'day', 'sales_date'],
  units: ['units', 'units_sold', 'qty', 'quantity', 'demand', 'sales_units'],
  stock: ['stock', 'current_stock', 'on_hand', 'inventory', 'stock_on_hand'],
  leadTimeDays: ['lead_time_days', 'lead_time', 'leadtime_days', 'lead_days'],
  unitCost: ['unit_cost', 'cost', 'unit_price', 'price'],
};

/** Split CSV text into rows of fields. Handles quotes, "" escapes, CRLF, BOM. */
export function parseCSVRows(text) {
  if (typeof text !== 'string') throw new TypeError('CSV input must be text.');
  const src = text.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; } else { inQuotes = false; }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field); field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else {
      field += ch;
    }
  }
  if (inQuotes) throw new Error('CSV has an unclosed quoted field. Check for a missing closing quote.');
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

function normaliseHeader(h) {
  return h.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

function parseNumber(raw) {
  if (raw === undefined || raw === null) return NaN;
  const cleaned = String(raw).trim().replace(/[$£€,]/g, '');
  if (cleaned === '') return NaN;
  return Number(cleaned);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(s) {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * Parse inventory CSV with header: sku,date,units,stock,lead_time_days,unit_cost
 * (aliases accepted — see HEADER_ALIASES). One row per SKU per day.
 * stock / lead_time_days / unit_cost may repeat on every row; the values from
 * each SKU's most recent row are used as its current snapshot.
 * Returns { skus: Map<sku, {sku, history:[{date,units}], stock, leadTimeDays, unitCost}>, warnings: string[] }
 * Invalid rows are skipped and reported in `warnings`; structural problems throw.
 */
export function parseInventoryCSV(text) {
  const rows = parseCSVRows(text);
  if (rows.length < 2) {
    throw new Error('CSV needs a header row plus at least one data row.');
  }
  const headers = rows[0].map(normaliseHeader);
  const col = {};
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    col[field] = headers.findIndex((h) => aliases.includes(h));
  }
  const missing = Object.entries(col).filter(([, i]) => i === -1).map(([f]) => f);
  if (missing.length) {
    throw new Error(
      `Missing required column(s): ${missing.join(', ')}. ` +
      'Expected header: sku,date,units,stock,lead_time_days,unit_cost',
    );
  }

  const warnings = [];
  const bySku = new Map();

  rows.slice(1).forEach((cells, idx) => {
    const line = idx + 2; // 1-based, after header
    const sku = (cells[col.sku] ?? '').trim();
    const date = (cells[col.date] ?? '').trim();
    const units = parseNumber(cells[col.units]);
    const stock = parseNumber(cells[col.stock]);
    const leadTimeDays = parseNumber(cells[col.leadTimeDays]);
    const unitCost = parseNumber(cells[col.unitCost]);

    if (!sku) { warnings.push(`Line ${line}: empty SKU — row skipped.`); return; }
    if (!isValidDate(date)) { warnings.push(`Line ${line}: date "${date}" is not YYYY-MM-DD — row skipped.`); return; }
    if (!Number.isFinite(units) || units < 0) { warnings.push(`Line ${line}: units "${cells[col.units]}" is not a non-negative number — row skipped.`); return; }

    if (!bySku.has(sku)) {
      bySku.set(sku, { sku, byDate: new Map(), snapshotDate: '', stock: 0, leadTimeDays: 0, unitCost: 0 });
    }
    const entry = bySku.get(sku);
    // Duplicate SKU+date rows are summed (e.g. two sales channels exported separately).
    entry.byDate.set(date, (entry.byDate.get(date) ?? 0) + units);

    if (date >= entry.snapshotDate) {
      entry.snapshotDate = date;
      if (Number.isFinite(stock) && stock >= 0) entry.stock = stock;
      else warnings.push(`Line ${line}: stock for ${sku} is missing/invalid — keeping previous value.`);
      if (Number.isFinite(leadTimeDays) && leadTimeDays >= 0) entry.leadTimeDays = leadTimeDays;
      else warnings.push(`Line ${line}: lead_time_days for ${sku} is missing/invalid — keeping previous value.`);
      if (Number.isFinite(unitCost) && unitCost >= 0) entry.unitCost = unitCost;
      else warnings.push(`Line ${line}: unit_cost for ${sku} is missing/invalid — keeping previous value.`);
    }
  });

  if (!bySku.size) throw new Error('No valid data rows found. Check the format: sku,date,units,stock,lead_time_days,unit_cost');

  const skus = new Map();
  for (const entry of bySku.values()) {
    const history = [...entry.byDate.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([date, units]) => ({ date, units }));
    skus.set(entry.sku, {
      sku: entry.sku,
      history,
      stock: entry.stock,
      leadTimeDays: entry.leadTimeDays,
      unitCost: entry.unitCost,
    });
  }
  return { skus, warnings };
}

/** Build the same SKU map from in-memory rows (used for the bundled sample). */
export function skusFromRows(rows) {
  const csv = [
    'sku,date,units,stock,lead_time_days,unit_cost',
    ...rows.map((r) => [r.sku, r.date, r.units, r.stock, r.leadTimeDays, r.unitCost].join(',')),
  ].join('\n');
  return parseInventoryCSV(csv).skus;
}

// ---------------------------------------------------------------------------
// Per-SKU analysis, ABC, risk flags
// ---------------------------------------------------------------------------

/**
 * Analyse one SKU. Options: serviceLevel (90/95/99), horizon (days),
 * seasonalNaive (bool).
 */
export function analyseSku(entry, { serviceLevel = 95, horizon = 30, seasonalNaive = false } = {}) {
  const values = entry.history.map((h) => h.units);
  const avgDailyDemand = mean(values);
  const sigmaDaily = stdDev(values);
  const forecast = forecastDemand(values, horizon, { seasonalNaive });
  const forecastTotal = forecast.reduce((a, b) => a + b, 0);
  const safety = safetyStock(sigmaDaily, entry.leadTimeDays, serviceLevel);
  const rop = reorderPoint(avgDailyDemand, entry.leadTimeDays, safety);
  const daysOfCover = avgDailyDemand > 0 ? entry.stock / avgDailyDemand : Infinity;
  const totalUnits = values.reduce((a, b) => a + b, 0);
  // No selling price in the input schema, so ABC uses demand value
  // (units × unit cost) as an honest revenue-share proxy.
  const demandValue = totalUnits * entry.unitCost;

  const belowReorderPoint = entry.stock <= rop;
  let risk = 'low';
  if (daysOfCover <= entry.leadTimeDays) risk = 'high'; // may stock out before a delivery lands
  else if (belowReorderPoint) risk = 'medium';
  const deadStock = entry.stock > 0 && daysOfCover > DEAD_STOCK_COVER_DAYS;

  return {
    sku: entry.sku,
    history: entry.history,
    values,
    stock: entry.stock,
    leadTimeDays: entry.leadTimeDays,
    unitCost: entry.unitCost,
    avgDailyDemand,
    sigmaDaily,
    forecast,
    forecastTotal,
    horizon,
    safetyStock: safety,
    reorderPoint: rop,
    daysOfCover,
    totalUnits,
    demandValue,
    stockValue: entry.stock * entry.unitCost,
    belowReorderPoint,
    risk,
    deadStock,
    abc: null, // filled by classifyABC
  };
}

/**
 * ABC classification by demand-value share: A = top SKUs up to ~70% of value,
 * B = next up to ~90%, C = the rest. An SKU that crosses a threshold belongs
 * to the higher class. Mutates and returns the analyses array.
 */
export function classifyABC(analyses) {
  const total = analyses.reduce((a, s) => a + s.demandValue, 0);
  const sorted = [...analyses].sort((a, b) => b.demandValue - a.demandValue);
  let cumulativeBefore = 0;
  for (const s of sorted) {
    const shareBefore = total > 0 ? cumulativeBefore / total : 1;
    s.abc = total <= 0 ? 'C' : shareBefore < 0.7 ? 'A' : shareBefore < 0.9 ? 'B' : 'C';
    s.demandValueShare = total > 0 ? s.demandValue / total : 0;
    cumulativeBefore += s.demandValue;
  }
  return analyses;
}

/** Analyse every SKU in a parsed map and classify ABC. Sorted by SKU. */
export function analyseAll(skuMap, options = {}) {
  const analyses = [...skuMap.values()].map((e) => analyseSku(e, options));
  classifyABC(analyses);
  return analyses.sort((a, b) => a.sku.localeCompare(b.sku));
}

// ---------------------------------------------------------------------------
// Purchase-order suggestions + dashboard KPIs
// ---------------------------------------------------------------------------

/**
 * Suggested order for SKUs at/below their reorder point:
 * qty = ceil(max(0, forecast horizon demand + safety stock − stock on hand)).
 * `overrides` (Map/object sku -> qty) replaces the suggested quantity
 * (the UI's editable quantities); line costs follow the override.
 */
export function buildPurchaseOrder(analyses, overrides = {}) {
  const get = overrides instanceof Map
    ? (sku) => overrides.get(sku)
    : (sku) => overrides[sku];
  const lines = analyses
    .filter((s) => s.belowReorderPoint && !s.deadStock)
    .map((s) => {
      const suggestedQty = Math.ceil(Math.max(0, s.forecastTotal + s.safetyStock - s.stock));
      const override = get(s.sku);
      const qty = Number.isFinite(override) ? Math.max(0, Math.round(override)) : suggestedQty;
      return {
        sku: s.sku,
        abc: s.abc,
        risk: s.risk,
        stock: s.stock,
        reorderPoint: s.reorderPoint,
        forecastTotal: s.forecastTotal,
        safetyStock: s.safetyStock,
        suggestedQty,
        qty,
        edited: qty !== suggestedQty,
        unitCost: s.unitCost,
        lineCost: qty * s.unitCost,
      };
    })
    .filter((l) => l.suggestedQty > 0 || l.qty > 0)
    .sort((a, b) => b.lineCost - a.lineCost);
  return { lines, totalCost: lines.reduce((a, l) => a + l.lineCost, 0), totalUnits: lines.reduce((a, l) => a + l.qty, 0) };
}

export function summarise(analyses, purchaseOrder) {
  const finiteCovers = analyses.map((s) => s.daysOfCover).filter(Number.isFinite);
  return {
    skuCount: analyses.length,
    atRiskCount: analyses.filter((s) => s.belowReorderPoint).length,
    highRiskCount: analyses.filter((s) => s.risk === 'high').length,
    deadStockCount: analyses.filter((s) => s.deadStock).length,
    deadStockValue: analyses.filter((s) => s.deadStock).reduce((a, s) => a + s.stockValue, 0),
    suggestedPoValue: purchaseOrder.totalCost,
    suggestedPoLines: purchaseOrder.lines.length,
    avgDaysCover: finiteCovers.length ? mean(finiteCovers) : 0,
    totalStockValue: analyses.reduce((a, s) => a + s.stockValue, 0),
  };
}

// ---------------------------------------------------------------------------
// Export: PO CSV + Markdown planning report
// ---------------------------------------------------------------------------

function csvCell(value) {
  const s = String(value ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const fmt = (n, dp = 1) => (Number.isFinite(n) ? n.toFixed(dp) : '∞');
const money = (n) => n.toFixed(2);

export function buildPoCsv(purchaseOrder) {
  const header = 'sku,abc_class,risk,stock_on_hand,reorder_point,forecast_demand,safety_stock,suggested_qty,order_qty,unit_cost,line_cost';
  const lines = purchaseOrder.lines.map((l) => [
    l.sku, l.abc, l.risk, l.stock, fmt(l.reorderPoint), fmt(l.forecastTotal),
    fmt(l.safetyStock), l.suggestedQty, l.qty, money(l.unitCost), money(l.lineCost),
  ].map(csvCell).join(','));
  lines.push(['TOTAL', '', '', '', '', '', '', '', purchaseOrder.totalUnits, '', money(purchaseOrder.totalCost)].join(','));
  return [header, ...lines].join('\n') + '\n';
}

export function buildMarkdownReport({ analyses, purchaseOrder, summary, options, datasetLabel, generatedAt }) {
  const { serviceLevel = 95, horizon = 30, seasonalNaive = false } = options ?? {};
  const method = seasonalNaive
    ? 'weekly seasonal-naive (last 7 days repeated)'
    : '50/50 blend of 14-day moving average and linear trend';
  const out = [];
  out.push('# InventoryIQ — demand & reorder plan');
  out.push('');
  out.push(`- Dataset: ${datasetLabel ?? 'uploaded CSV'}`);
  out.push(`- Generated: ${generatedAt ?? new Date().toISOString()}`);
  out.push(`- Forecast horizon: ${horizon} days · method: ${method} (classical forecasting — no ML/LLM)`);
  out.push(`- Service level: ${serviceLevel}% (z = ${zForServiceLevel(serviceLevel)}) · safety stock = z × σ × √lead time`);
  out.push('- ABC class by demand-value share (units × unit cost, a revenue-share proxy — no selling price in the input).');
  out.push('');
  out.push('## Headline numbers');
  out.push('');
  out.push(`- SKUs analysed: ${summary.skuCount}`);
  out.push(`- SKUs at/below reorder point: ${summary.atRiskCount} (${summary.highRiskCount} high risk — cover ≤ lead time)`);
  out.push(`- Dead stock: ${summary.deadStockCount} SKU(s), ${money(summary.deadStockValue)} tied up (>${DEAD_STOCK_COVER_DAYS} days of cover)`);
  out.push(`- Suggested purchase order: ${summary.suggestedPoLines} line(s), ${purchaseOrder.totalUnits} units, ${money(summary.suggestedPoValue)}`);
  out.push(`- Average days of cover: ${fmt(summary.avgDaysCover)} · total stock value: ${money(summary.totalStockValue)}`);
  out.push('');
  out.push('## SKU plan');
  out.push('');
  out.push('| SKU | ABC | Avg/day | σ/day | Stock | Lead (d) | Safety stock | Reorder point | Days cover | Risk | Flags |');
  out.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |');
  for (const s of analyses) {
    const flags = [s.belowReorderPoint ? 'below ROP' : '', s.deadStock ? 'dead stock' : ''].filter(Boolean).join(', ') || '—';
    out.push(`| ${s.sku} | ${s.abc} | ${fmt(s.avgDailyDemand, 2)} | ${fmt(s.sigmaDaily, 2)} | ${s.stock} | ${s.leadTimeDays} | ${fmt(s.safetyStock)} | ${fmt(s.reorderPoint)} | ${fmt(s.daysOfCover)} | ${s.risk} | ${flags} |`);
  }
  out.push('');
  out.push('## Suggested purchase order');
  out.push('');
  if (!purchaseOrder.lines.length) {
    out.push('No SKUs are at/below their reorder point — no order suggested.');
  } else {
    out.push('| SKU | Stock | Reorder point | Forecast demand | Safety stock | Order qty | Unit cost | Line cost |');
    out.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const l of purchaseOrder.lines) {
      out.push(`| ${l.sku} | ${l.stock} | ${fmt(l.reorderPoint)} | ${fmt(l.forecastTotal)} | ${fmt(l.safetyStock)} | ${l.qty}${l.edited ? ' (edited)' : ''} | ${money(l.unitCost)} | ${money(l.lineCost)} |`);
    }
    out.push(`| **Total** | | | | | **${purchaseOrder.totalUnits}** | | **${money(purchaseOrder.totalCost)}** |`);
  }
  out.push('');
  out.push('## Notes & limitations');
  out.push('');
  out.push('- Classical formulas only: demand is assumed roughly stationary apart from a linear trend (or weekly pattern in seasonal-naive mode); promotions, price changes and supply disruptions are not modelled.');
  out.push('- σ is the population standard deviation of daily demand over the supplied history; lead time is treated as fixed.');
  out.push('- Suggested qty = forecast horizon demand + safety stock − stock on hand, rounded up. No pack sizes, MOQs, budgets or warehouse capacity are applied — review before ordering.');
  out.push('- Generated entirely in the browser by InventoryIQ; the source data never left the tab.');
  out.push('');
  return out.join('\n');
}
