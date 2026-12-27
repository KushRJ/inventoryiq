// Bundled sample dataset — fictional, deterministic, generated in-page.
// 12 SKUs × 90 days of daily sales with current stock, lead time and unit cost.
// A seeded PRNG (mulberry32) makes every load identical, works from file://,
// and needs no fetch. The mix is deliberate: a few SKUs below their reorder
// point, a couple of dead-stock lines, rising/falling trends and weekly
// seasonality, so every panel of the dashboard has something to show.

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// base = starting units/day, trend = units/day change per day,
// weekly = weekend uplift factor, noise = relative noise scale.
const SKU_DEFS = [
  { sku: 'SKU-1001 USB-C Cable',        base: 42,  trend: 0.08,  weekly: 0.85, noise: 0.22, stock: 180, leadTimeDays: 7,  unitCost: 4.5 },
  { sku: 'SKU-1002 Wireless Mouse',     base: 28,  trend: 0.05,  weekly: 0.9,  noise: 0.2,  stock: 520, leadTimeDays: 10, unitCost: 18 },
  { sku: 'SKU-1003 Mech Keyboard',      base: 12,  trend: 0.03,  weekly: 0.92, noise: 0.28, stock: 60,  leadTimeDays: 14, unitCost: 55 },
  { sku: 'SKU-1004 Laptop Stand',       base: 9,   trend: -0.01, weekly: 0.95, noise: 0.25, stock: 60,  leadTimeDays: 7,  unitCost: 32 },
  { sku: 'SKU-1005 ANC Headphones',     base: 7,   trend: 0.04,  weekly: 1.15, noise: 0.3,  stock: 45,  leadTimeDays: 21, unitCost: 89 },
  { sku: 'SKU-1006 HD Webcam',          base: 15,  trend: 0,     weekly: 0.88, noise: 0.24, stock: 310, leadTimeDays: 10, unitCost: 38 },
  { sku: 'SKU-1007 Desk Lamp',          base: 6,   trend: -0.03, weekly: 1.05, noise: 0.26, stock: 950, leadTimeDays: 7,  unitCost: 24 },
  { sku: 'SKU-1008 Phone Case',         base: 55,  trend: 0.12,  weekly: 1.1,  noise: 0.2,  stock: 900, leadTimeDays: 5,  unitCost: 6 },
  { sku: 'SKU-1009 Power Bank',         base: 20,  trend: 0.06,  weekly: 1.12, noise: 0.24, stock: 130, leadTimeDays: 12, unitCost: 22 },
  { sku: 'SKU-1010 Monitor Arm',        base: 4,   trend: 0.01,  weekly: 0.94, noise: 0.3,  stock: 95,  leadTimeDays: 14, unitCost: 47 },
  { sku: 'SKU-1011 Legacy VGA Adapter', base: 1.2, trend: -0.008, weekly: 1,   noise: 0.45, stock: 480, leadTimeDays: 7,  unitCost: 9 },
  { sku: 'SKU-1012 Smart Speaker',      base: 18,  trend: 0.09,  weekly: 1.18, noise: 0.22, stock: 260, leadTimeDays: 9,  unitCost: 42 },
];

export const SAMPLE_DAYS = 90;
export const SAMPLE_LABEL = 'Bundled sample — 12 fictional SKUs × 90 days (deterministic, seeded)';

/** Rows in the documented CSV schema: {sku,date,units,stock,leadTimeDays,unitCost}. */
export function buildSampleRows() {
  const start = Date.UTC(2026, 8, 28); // 2026-09-28; 90 days ends 2026-12-26
  const rows = [];
  SKU_DEFS.forEach((def, skuIdx) => {
    const rand = mulberry32(20261227 + skuIdx * 7919);
    for (let day = 0; day < SAMPLE_DAYS; day += 1) {
      const date = new Date(start + day * 86400000);
      const dow = date.getUTCDay();
      const weekend = dow === 0 || dow === 6;
      const expected = Math.max(0.1, def.base + def.trend * day) * (weekend ? def.weekly : 1);
      const noise = (rand() + rand() - 1) * def.noise; // roughly triangular, ±noise
      const units = Math.max(0, Math.round(expected * (1 + noise)));
      rows.push({
        sku: def.sku,
        date: date.toISOString().slice(0, 10),
        units,
        stock: def.stock,
        leadTimeDays: def.leadTimeDays,
        unitCost: def.unitCost,
      });
    }
  });
  return rows;
}

/** The sample as CSV text, so "download sample CSV" / paste round-trips work. */
export function sampleCsvText() {
  const lines = ['sku,date,units,stock,lead_time_days,unit_cost'];
  for (const r of buildSampleRows()) {
    lines.push(`${r.sku},${r.date},${r.units},${r.stock},${r.leadTimeDays},${r.unitCost}`);
  }
  return lines.join('\n') + '\n';
}
