import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCSVRows, parseInventoryCSV, skusFromRows, mean, stdDev, movingAverage,
  linearTrend, forecastDemand, zForServiceLevel, safetyStock, reorderPoint,
  analyseSku, analyseAll, classifyABC, buildPurchaseOrder, summarise,
  buildPoCsv, buildMarkdownReport,
} from '../js/inventory-core.js';
import { buildSampleRows, sampleCsvText } from '../js/sample-data.js';

const approx = (actual, expected, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < eps, `${actual} ≈ ${expected}`);

const HEADER = 'sku,date,units,stock,lead_time_days,unit_cost';

// ------------------------------------------------------------- CSV parser
test('parseCSVRows handles quoted fields, embedded commas and "" escapes', () => {
  const rows = parseCSVRows('sku,note\n"SKU-1, blue","say ""hi"""\nSKU-2,plain');
  assert.deepEqual(rows[1], ['SKU-1, blue', 'say "hi"']);
  assert.deepEqual(rows[2], ['SKU-2', 'plain']);
});

test('parseCSVRows handles CRLF, BOM and trailing blank lines', () => {
  const rows = parseCSVRows('\uFEFFa,b\r\n1,2\r\n\r\n');
  assert.deepEqual(rows, [['a', 'b'], ['1', '2']]);
});

test('parseCSVRows throws on unclosed quote', () => {
  assert.throws(() => parseCSVRows('a,b\n"oops,2'), /unclosed quoted field/);
});

test('parseInventoryCSV groups by SKU, sorts history, uses latest snapshot', () => {
  const { skus, warnings } = parseInventoryCSV([
    HEADER,
    'SKU-1,2026-12-02,12,90,7,5',
    'SKU-1,2026-12-01,10,100,7,5',
    'SKU-2,2026-12-01,3,40,14,20',
  ].join('\n'));
  assert.equal(warnings.length, 0);
  const s1 = skus.get('SKU-1');
  assert.deepEqual(s1.history.map((h) => h.units), [10, 12]); // date order
  assert.equal(s1.stock, 90); // most recent row wins
  assert.equal(s1.leadTimeDays, 7);
  assert.equal(skus.get('SKU-2').unitCost, 20);
});

test('parseInventoryCSV accepts header aliases and quoted SKU names', () => {
  const { skus } = parseInventoryCSV(
    'Item,Day,Units Sold,On Hand,Lead Time,Cost\n"Widget, Large",2026-12-01,5,50,7,3.5',
  );
  assert.equal(skus.get('Widget, Large').stock, 50);
});

test('parseInventoryCSV sums duplicate SKU+date rows', () => {
  const { skus } = parseInventoryCSV([HEADER,
    'SKU-1,2026-12-01,4,50,7,5',
    'SKU-1,2026-12-01,6,50,7,5',
  ].join('\n'));
  assert.deepEqual(skus.get('SKU-1').history, [{ date: '2026-12-01', units: 10 }]);
});

test('parseInventoryCSV skips invalid rows with warnings, keeps valid ones', () => {
  const { skus, warnings } = parseInventoryCSV([HEADER,
    'SKU-1,2026-12-01,10,50,7,5',
    'SKU-1,01/12/2026,10,50,7,5', // wrong date format
    'SKU-1,2026-12-03,-2,50,7,5', // negative units
    ',2026-12-03,5,50,7,5', // empty SKU
  ].join('\n'));
  assert.equal(skus.get('SKU-1').history.length, 1);
  assert.equal(warnings.length, 3);
});

test('parseInventoryCSV throws on missing columns / empty input', () => {
  assert.throws(() => parseInventoryCSV('sku,date,units\nSKU-1,2026-12-01,5'), /Missing required column/);
  assert.throws(() => parseInventoryCSV(HEADER), /at least one data row/);
  assert.throws(() => parseInventoryCSV([HEADER, ',bad,-1,x,y,z'].join('\n')), /No valid data rows/);
});

// ------------------------------------------------------------- statistics
test('mean / stdDev / movingAverage on known series', () => {
  approx(mean([2, 4, 6]), 4);
  approx(stdDev([2, 4, 6]), Math.sqrt(8 / 3)); // population σ
  approx(stdDev([5, 5, 5]), 0);
  approx(movingAverage([1, 2, 3, 4, 100], 2), 52);
  approx(movingAverage([3, 6], 14), 4.5); // window larger than series
});

test('linearTrend recovers slope and intercept', () => {
  const { slope, intercept } = linearTrend([10, 12, 14, 16]);
  approx(slope, 2);
  approx(intercept, 10);
  assert.deepEqual(linearTrend([7]), { slope: 0, intercept: 7 });
});

// ------------------------------------------------------------- forecasting
test('forecast blend: constant series forecasts the constant', () => {
  assert.deepEqual(forecastDemand(Array(30).fill(10), 14), Array(14).fill(10));
});

test('forecast blend: 50/50 of 14-day MA and trend extrapolation', () => {
  // Series 0,2,4,...,38 (n=20): trend at x=20 is 40; last-14 MA = mean(12..38 step2)=25
  const series = Array.from({ length: 20 }, (_, i) => i * 2);
  const [first] = forecastDemand(series, 30);
  approx(first, 0.5 * 25 + 0.5 * 40);
  assert.equal(forecastDemand(series, 30).length, 30);
});

test('forecast clamps a declining trend at zero, never negative', () => {
  const series = Array.from({ length: 20 }, (_, i) => Math.max(0, 20 - i * 2));
  assert.ok(forecastDemand(series, 30).every((v) => v >= 0));
});

test('seasonal-naive repeats the last 7 days cyclically', () => {
  const series = [100, 100, 100, 1, 2, 3, 4, 5, 6, 7];
  assert.deepEqual(
    forecastDemand(series, 9, { seasonalNaive: true }),
    [1, 2, 3, 4, 5, 6, 7, 1, 2],
  );
});

test('seasonal-naive falls back to the blend with < 7 days history', () => {
  assert.deepEqual(
    forecastDemand([10, 10, 10], 3, { seasonalNaive: true }),
    forecastDemand([10, 10, 10], 3),
  );
  assert.deepEqual(forecastDemand([], 4), [0, 0, 0, 0]);
});

// ------------------------------------------------------------- safety stock / ROP
test('z values for 90/95/99% service levels (percent and fraction)', () => {
  assert.equal(zForServiceLevel(90), 1.2816);
  assert.equal(zForServiceLevel(95), 1.6449);
  assert.equal(zForServiceLevel(0.99), 2.3263);
  assert.throws(() => zForServiceLevel(80), RangeError);
});

test('safety stock = z × σ × √leadTime', () => {
  approx(safetyStock(10, 9, 95), 1.6449 * 10 * 3);
  approx(safetyStock(10, 4, 90), 1.2816 * 10 * 2);
  approx(safetyStock(0, 9, 99), 0); // no variability, no safety stock
  assert.ok(safetyStock(10, 9, 99) > safetyStock(10, 9, 90));
});

test('reorder point = avg daily demand × lead time + safety stock', () => {
  approx(reorderPoint(20, 7, 30), 170);
});

// ------------------------------------------------------------- analysis / risk / ABC
function entry(sku, values, { stock = 0, leadTimeDays = 7, unitCost = 10 } = {}) {
  return {
    sku, stock, leadTimeDays, unitCost,
    history: values.map((units, i) => ({ date: `2026-12-${String(i + 1).padStart(2, '0')}`, units })),
  };
}

test('analyseSku computes demand, cover, ROP and flags consistently', () => {
  const a = analyseSku(entry('SKU-1', Array(30).fill(10), { stock: 50, leadTimeDays: 7 }),
    { serviceLevel: 95, horizon: 30 });
  approx(a.avgDailyDemand, 10);
  approx(a.sigmaDaily, 0);
  approx(a.safetyStock, 0);
  approx(a.reorderPoint, 70);
  approx(a.daysOfCover, 5);
  assert.equal(a.belowReorderPoint, true);
  assert.equal(a.risk, 'high'); // cover 5d ≤ lead time 7d
  approx(a.forecastTotal, 300);
});

test('risk bands: medium below ROP with cover > lead time, low otherwise', () => {
  // σ > 0 inflates ROP above lead-time demand, so stock can be below ROP
  // while cover still exceeds lead time.
  const spiky = Array.from({ length: 30 }, (_, i) => (i % 2 ? 30 : 0)); // avg 15, σ 15
  const medium = analyseSku(entry('M', spiky, { stock: 120, leadTimeDays: 7 }), { serviceLevel: 99, horizon: 14 });
  assert.ok(medium.reorderPoint > 120 && medium.daysOfCover > 7);
  assert.equal(medium.risk, 'medium');
  const low = analyseSku(entry('L', Array(30).fill(10), { stock: 500, leadTimeDays: 7 }), {});
  assert.equal(low.risk, 'low');
  assert.equal(low.belowReorderPoint, false);
});

test('dead-stock flag: >180 days cover (incl. zero demand with stock)', () => {
  const dead = analyseSku(entry('D', Array(30).fill(1), { stock: 500 }), {});
  assert.equal(dead.deadStock, true);
  const zeroDemand = analyseSku(entry('Z', Array(30).fill(0), { stock: 10 }), {});
  assert.equal(zeroDemand.daysOfCover, Infinity);
  assert.equal(zeroDemand.deadStock, true);
  const healthy = analyseSku(entry('H', Array(30).fill(10), { stock: 500 }), {});
  assert.equal(healthy.deadStock, false);
});

test('ABC: A up to ~70% of demand value, B to ~90%, C the rest', () => {
  const mk = (sku, demandValue) => ({ sku, demandValue });
  const analyses = [mk('a', 50), mk('b', 25), mk('c', 15), mk('d', 10)]; // total 100
  classifyABC(analyses);
  const bySku = Object.fromEntries(analyses.map((s) => [s.sku, s.abc]));
  // a: 0% before → A; b: 50% before → A (crosses 70); c: 75% before → B; d: 90% before → C
  assert.deepEqual(bySku, { a: 'A', b: 'A', c: 'B', d: 'C' });
  approx(analyses[0].demandValueShare, 0.5);
});

test('ABC: zero total demand value classifies everything C', () => {
  const analyses = [{ sku: 'x', demandValue: 0 }, { sku: 'y', demandValue: 0 }];
  classifyABC(analyses);
  assert.ok(analyses.every((s) => s.abc === 'C'));
});

// ------------------------------------------------------------- purchase order
test('PO includes only below-ROP SKUs; qty = ceil(forecast + safety − stock)', () => {
  const analyses = analyseAll(new Map([
    ['LOW', entry('LOW', Array(30).fill(10), { stock: 50, leadTimeDays: 7, unitCost: 2 })],
    ['OK', entry('OK', Array(30).fill(10), { stock: 900, leadTimeDays: 7, unitCost: 2 })],
    ['DEAD', entry('DEAD', Array(30).fill(1), { stock: 500, leadTimeDays: 7, unitCost: 2 })],
  ]), { serviceLevel: 95, horizon: 30 });
  const po = buildPurchaseOrder(analyses);
  assert.equal(po.lines.length, 1);
  assert.equal(po.lines[0].sku, 'LOW');
  assert.equal(po.lines[0].suggestedQty, 250); // 300 forecast + 0 safety − 50 stock
  assert.equal(po.lines[0].lineCost, 500);
  assert.equal(po.totalCost, 500);
  assert.equal(po.totalUnits, 250);
});

test('PO rounding: fractional need rounds up to whole units', () => {
  const analyses = analyseAll(new Map([
    ['F', entry('F', Array(30).fill(10.2), { stock: 0, leadTimeDays: 1, unitCost: 1 })],
  ]), { serviceLevel: 95, horizon: 14 });
  const po = buildPurchaseOrder(analyses);
  // forecast ≈ 142.8, safety 0, stock 0 → ceil = 143
  assert.equal(po.lines[0].suggestedQty, 143);
});

test('PO editable overrides change qty, line cost and totals; zero drops cost', () => {
  const analyses = analyseAll(new Map([
    ['LOW', entry('LOW', Array(30).fill(10), { stock: 50, leadTimeDays: 7, unitCost: 2 })],
  ]), { horizon: 30 });
  const edited = buildPurchaseOrder(analyses, new Map([['LOW', 100]]));
  assert.equal(edited.lines[0].qty, 100);
  assert.equal(edited.lines[0].edited, true);
  assert.equal(edited.totalCost, 200);
  const zeroed = buildPurchaseOrder(analyses, { LOW: 0 });
  assert.equal(zeroed.totalCost, 0);
  assert.equal(zeroed.lines[0].suggestedQty, 250); // suggestion still visible
});

// ------------------------------------------------------------- export + summary
test('PO CSV has header, escaped SKUs, line costs and a TOTAL row', () => {
  const analyses = analyseAll(new Map([
    ['Widget, Large', entry('Widget, Large', Array(30).fill(10), { stock: 50, leadTimeDays: 7, unitCost: 2 })],
  ]), { horizon: 30 });
  const csv = buildPoCsv(buildPurchaseOrder(analyses));
  const lines = csv.trim().split('\n');
  assert.match(lines[0], /^sku,abc_class,risk,/);
  assert.match(lines[1], /^"Widget, Large",A,high,50,/);
  assert.match(lines[2], /^TOTAL,,,,,,,,250,,500\.00$/);
});

test('summarise counts at-risk / dead stock and averages cover', () => {
  const analyses = analyseAll(new Map([
    ['LOW', entry('LOW', Array(30).fill(10), { stock: 50, leadTimeDays: 7, unitCost: 2 })],
    ['DEAD', entry('DEAD', Array(30).fill(1), { stock: 500, leadTimeDays: 7, unitCost: 3 })],
    ['OK', entry('OK', Array(30).fill(10), { stock: 200, leadTimeDays: 7, unitCost: 1 })],
  ]), { horizon: 30 });
  const s = summarise(analyses, buildPurchaseOrder(analyses));
  assert.equal(s.skuCount, 3);
  assert.equal(s.atRiskCount, 1);
  assert.equal(s.highRiskCount, 1);
  assert.equal(s.deadStockCount, 1);
  assert.equal(s.deadStockValue, 1500);
  approx(s.avgDaysCover, (5 + 500 + 20) / 3);
});

test('Markdown report contains headline, SKU table, PO and honest limitations', () => {
  const analyses = analyseAll(skusFromRows(buildSampleRows()), { serviceLevel: 95, horizon: 30 });
  const po = buildPurchaseOrder(analyses);
  const report = buildMarkdownReport({
    analyses, purchaseOrder: po, summary: summarise(analyses, po),
    options: { serviceLevel: 95, horizon: 30, seasonalNaive: false },
    datasetLabel: 'test sample', generatedAt: '2026-12-27T00:00:00Z',
  });
  assert.match(report, /# InventoryIQ — demand & reorder plan/);
  assert.match(report, /classical forecasting — no ML\/LLM/);
  assert.match(report, /## Suggested purchase order/);
  assert.match(report, /## Notes & limitations/);
  assert.match(report, /SKU-1001 USB-C Cable/);
  assert.ok(report.includes(`**${po.totalCost.toFixed(2)}**`));
});

// ------------------------------------------------------------- bundled sample
test('bundled sample: 12 SKUs × 90 days, deterministic, round-trips via CSV', () => {
  const rows = buildSampleRows();
  assert.equal(rows.length, 12 * 90);
  assert.deepEqual(buildSampleRows(), rows); // seeded → identical every load
  const { skus, warnings } = parseInventoryCSV(sampleCsvText());
  assert.equal(warnings.length, 0);
  assert.equal(skus.size, 12);
  for (const s of skus.values()) assert.equal(s.history.length, 90);
});

test('bundled sample headline: at-risk SKUs, dead stock and a non-empty PO', () => {
  const analyses = analyseAll(skusFromRows(buildSampleRows()), { serviceLevel: 95, horizon: 30 });
  const po = buildPurchaseOrder(analyses);
  const s = summarise(analyses, po);
  assert.equal(s.skuCount, 12);
  assert.ok(s.atRiskCount >= 3, `at-risk ${s.atRiskCount}`);
  assert.ok(s.deadStockCount >= 1, `dead ${s.deadStockCount}`);
  assert.ok(po.lines.length >= 3 && po.totalCost > 0);
  // Every ABC class is represented in the sample.
  assert.deepEqual([...new Set(analyses.map((a) => a.abc))].sort(), ['A', 'B', 'C']);
});
