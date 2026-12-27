// InventoryIQ — DOM wiring only. All maths lives in inventory-core.js (pure, tested).
import {
  parseInventoryCSV, skusFromRows, analyseAll, buildPurchaseOrder, summarise,
  buildPoCsv, buildMarkdownReport,
} from './inventory-core.js';
import { buildSampleRows, sampleCsvText, SAMPLE_LABEL } from './sample-data.js';
import { drawSkuChart } from './charts.js';

const $ = (id) => document.getElementById(id);
const els = {
  status: $('dataset-status'), file: $('csv-file'), paste: $('csv-paste'),
  loadPaste: $('load-paste'), loadSample: $('load-sample'), downloadSample: $('download-sample'),
  error: $('data-error'), warnings: $('data-warnings'),
  serviceLevel: $('service-level'), horizon: $('horizon'), seasonal: $('seasonal'),
  kpis: $('kpi-grid'), chartSku: $('chart-sku'), chart: $('sku-chart'),
  chartCaption: $('chart-caption'), chartDataText: $('chart-data-text'),
  filter: $('table-filter'), flagFilter: $('flag-filter'),
  tableHead: $('sku-table-head'), tableBody: $('sku-table-body'), tableEmpty: $('table-empty'),
  poBody: $('po-table-body'), poFoot: $('po-table-foot'), poEmpty: $('po-empty'),
  resetPo: $('reset-po'), exportPo: $('export-po'), exportReport: $('export-report'),
};

const state = {
  skuMap: null,
  datasetLabel: '',
  analyses: [],
  purchaseOrder: { lines: [], totalCost: 0, totalUnits: 0 },
  summary: null,
  qtyOverrides: new Map(),
  sortKey: 'riskRank',
  sortDir: 1,
};

const money = (n) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: n >= 1000 ? 0 : 2 });
const fmt = (n, dp = 1) => (Number.isFinite(n) ? n.toFixed(dp) : '∞');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function options() {
  return {
    serviceLevel: Number(els.serviceLevel.value),
    horizon: Number(els.horizon.value),
    seasonalNaive: els.seasonal.checked,
  };
}

// ---------------------------------------------------------------- data in
function showError(message) {
  els.error.hidden = !message;
  els.error.textContent = message ?? '';
}

function showWarnings(warnings) {
  if (!warnings.length) { els.warnings.hidden = true; els.warnings.innerHTML = ''; return; }
  els.warnings.hidden = false;
  const shown = warnings.slice(0, 12);
  els.warnings.innerHTML =
    `<strong>${warnings.length} row issue(s)</strong> — valid rows were still planned:` +
    `<ul>${shown.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` +
    (warnings.length > shown.length ? `<p>…and ${warnings.length - shown.length} more.</p>` : '');
}

function setDataset(skuMap, label, warnings = []) {
  state.skuMap = skuMap;
  state.datasetLabel = label;
  state.qtyOverrides.clear();
  showError('');
  showWarnings(warnings);
  const days = Math.max(...[...skuMap.values()].map((s) => s.history.length));
  els.status.textContent = `${label} · ${skuMap.size} SKUs · up to ${days} days of history each. Planned locally — nothing left this tab.`;
  // Keep the chart selection if the SKU still exists, else default to the riskiest.
  const previous = els.chartSku.value;
  els.chartSku.innerHTML = [...skuMap.keys()].sort()
    .map((sku) => `<option value="${esc(sku)}">${esc(sku)}</option>`).join('');
  if ([...skuMap.keys()].includes(previous)) els.chartSku.value = previous;
  recompute();
  if (!previous) {
    const riskiest = [...state.analyses].sort((a, b) => a.daysOfCover - b.daysOfCover)[0];
    if (riskiest) { els.chartSku.value = riskiest.sku; renderChart(); }
  }
}

function loadSample() {
  setDataset(skusFromRows(buildSampleRows()), SAMPLE_LABEL);
}

function loadCsvText(text, label) {
  try {
    const { skus, warnings } = parseInventoryCSV(text);
    setDataset(skus, label, warnings);
  } catch (err) {
    showError(`Could not plan from that CSV: ${err.message}`);
    els.status.textContent = 'The previous dataset is still shown below.';
  }
}

// ---------------------------------------------------------------- compute + render
function recompute() {
  if (!state.skuMap) return;
  state.analyses = analyseAll(state.skuMap, options());
  state.purchaseOrder = buildPurchaseOrder(state.analyses, state.qtyOverrides);
  state.summary = summarise(state.analyses, state.purchaseOrder);
  renderKpis();
  renderChart();
  renderTable();
  renderPo();
}

function renderKpis() {
  const s = state.summary;
  const cards = [
    {
      label: 'SKUs at risk', value: `${s.atRiskCount} / ${s.skuCount}`, cls: s.atRiskCount ? 'kpi-danger' : 'kpi-good',
      sub: `${s.highRiskCount} high risk (cover ≤ lead time) — at/below reorder point`,
    },
    {
      label: 'Dead-stock value', value: money(s.deadStockValue), cls: s.deadStockCount ? 'kpi-amber' : 'kpi-good',
      sub: `${s.deadStockCount} SKU(s) with >180 days of cover`,
    },
    {
      label: 'Suggested PO value', value: money(s.suggestedPoValue), cls: 'kpi-amber',
      sub: `${s.suggestedPoLines} line(s), ${state.purchaseOrder.totalUnits.toLocaleString()} units (${options().horizon}-day cover)`,
    },
    {
      label: 'Avg days of cover', value: fmt(s.avgDaysCover, 0), cls: '',
      sub: `across all SKUs · stock value ${money(s.totalStockValue)} (dead stock skews the average)`,
    },
  ];
  els.kpis.innerHTML = cards.map((c) => `
    <article class="kpi ${c.cls}">
      <p class="kpi-label">${esc(c.label)}</p>
      <p class="kpi-value">${esc(c.value)}</p>
      <p class="kpi-sub">${esc(c.sub)}</p>
    </article>`).join('');
}

function renderChart() {
  const analysis = state.analyses.find((a) => a.sku === els.chartSku.value) ?? state.analyses[0];
  if (!analysis) return;
  if (els.chartSku.value !== analysis.sku) els.chartSku.value = analysis.sku;
  drawSkuChart(els.chart, analysis);
  const method = options().seasonalNaive ? 'weekly seasonal-naive' : 'moving-average + trend blend';
  els.chart.setAttribute('aria-label',
    `Chart for ${analysis.sku}: ${analysis.values.length} days of demand history averaging ${fmt(analysis.avgDailyDemand, 1)} units per day, ` +
    `${analysis.horizon}-day forecast totalling ${fmt(analysis.forecastTotal, 0)} units, reorder point ${fmt(analysis.reorderPoint, 0)} units.`);
  els.chartCaption.textContent =
    `${analysis.sku} — stock ${analysis.stock} units (${fmt(analysis.daysOfCover)} days of cover), ` +
    `reorder point ${fmt(analysis.reorderPoint, 0)} units, safety stock ${fmt(analysis.safetyStock, 0)} units ` +
    `at ${options().serviceLevel}% service level. Forecast (${method}): ${fmt(analysis.forecastTotal, 0)} units over ${analysis.horizon} days.`;
  els.chartDataText.textContent =
    `History: ${analysis.history[0]?.date} to ${analysis.history[analysis.history.length - 1]?.date}, ` +
    `avg ${fmt(analysis.avgDailyDemand, 2)}/day, σ ${fmt(analysis.sigmaDaily, 2)}/day. ` +
    `Forecast daily values: ${analysis.forecast.map((v) => fmt(v, 1)).join(', ')}.`;
}

const COLUMNS = [
  { key: 'sku', label: 'SKU' },
  { key: 'abc', label: 'ABC' },
  { key: 'avgDailyDemand', label: 'Avg/day', num: true },
  { key: 'sigmaDaily', label: 'σ/day', num: true },
  { key: 'stock', label: 'Stock', num: true },
  { key: 'leadTimeDays', label: 'Lead (d)', num: true },
  { key: 'safetyStock', label: 'Safety stock', num: true },
  { key: 'reorderPoint', label: 'Reorder point', num: true },
  { key: 'daysOfCover', label: 'Days cover', num: true },
  { key: 'riskRank', label: 'Risk / flags' },
];
const RISK_RANK = { high: 0, medium: 1, low: 2 };

function visibleAnalyses() {
  const q = els.filter.value.trim().toLowerCase();
  const flag = els.flagFilter.value;
  const rows = state.analyses.filter((a) => {
    if (q && !a.sku.toLowerCase().includes(q)) return false;
    if (flag === 'risk') return a.belowReorderPoint;
    if (flag === 'high') return a.risk === 'high';
    if (flag === 'dead') return a.deadStock;
    if (['A', 'B', 'C'].includes(flag)) return a.abc === flag;
    return true;
  });
  const key = state.sortKey;
  const val = (a) => (key === 'riskRank' ? RISK_RANK[a.risk] : a[key]);
  return rows.sort((a, b) => {
    const [va, vb] = [val(a), val(b)];
    const cmp = typeof va === 'string' ? va.localeCompare(vb) : va - vb;
    return cmp * state.sortDir || a.sku.localeCompare(b.sku);
  });
}

function renderTable() {
  els.tableHead.innerHTML = COLUMNS.map((c) => {
    const sorted = state.sortKey === c.key;
    const ariaSort = sorted ? (state.sortDir === 1 ? 'ascending' : 'descending') : 'none';
    return `<th scope="col" class="${c.num ? 'num' : ''}" aria-sort="${ariaSort}">` +
      `<button type="button" class="sort-btn" data-sort="${c.key}" aria-label="Sort by ${esc(c.label)}">${esc(c.label)}</button></th>`;
  }).join('');
  els.tableHead.querySelectorAll('[data-sort]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.sort;
      if (state.sortKey === key) state.sortDir *= -1;
      else { state.sortKey = key; state.sortDir = 1; }
      renderTable();
    });
  });

  const rows = visibleAnalyses();
  els.tableEmpty.hidden = rows.length > 0;
  els.tableBody.innerHTML = rows.map((a) => `
    <tr>
      <td>${esc(a.sku)}</td>
      <td><span class="pill pill-abc-${a.abc}" title="${fmt((a.demandValueShare ?? 0) * 100, 1)}% of demand value">${a.abc}</span></td>
      <td class="num">${fmt(a.avgDailyDemand, 2)}</td>
      <td class="num">${fmt(a.sigmaDaily, 2)}</td>
      <td class="num">${a.stock.toLocaleString()}</td>
      <td class="num">${a.leadTimeDays}</td>
      <td class="num">${fmt(a.safetyStock)}</td>
      <td class="num">${fmt(a.reorderPoint)}</td>
      <td class="num">${fmt(a.daysOfCover)}</td>
      <td><span class="pill pill-${a.risk}">${a.risk} risk</span>${a.deadStock ? ' <span class="pill pill-dead">dead stock</span>' : ''}${a.belowReorderPoint ? ' <span class="pill pill-medium">below ROP</span>' : ''}</td>
    </tr>`).join('');
}

function renderPo() {
  const po = state.purchaseOrder;
  els.poEmpty.hidden = po.lines.length > 0;
  els.poBody.innerHTML = po.lines.map((l, i) => `
    <tr>
      <td>${esc(l.sku)}</td>
      <td><span class="pill pill-abc-${l.abc}">${l.abc}</span></td>
      <td><span class="pill pill-${l.risk}">${l.risk}</span></td>
      <td class="num">${l.stock.toLocaleString()}</td>
      <td class="num">${fmt(l.reorderPoint)}</td>
      <td class="num">${fmt(l.forecastTotal, 0)}</td>
      <td class="num">${fmt(l.safetyStock, 0)}</td>
      <td class="num">
        <label class="sr-only" for="qty-${i}">Order quantity for ${esc(l.sku)} (suggested ${l.suggestedQty})</label>
        <input class="qty-input" type="number" min="0" step="1" id="qty-${i}"
               data-sku="${esc(l.sku)}" value="${l.qty}">
        ${l.edited ? `<span class="edited-note">edited · suggested ${l.suggestedQty.toLocaleString()}</span>` : ''}
      </td>
      <td class="num">${money(l.unitCost)}</td>
      <td class="num">${money(l.lineCost)}</td>
    </tr>`).join('');
  els.poFoot.innerHTML = po.lines.length ? `
    <tr><td colspan="7">Total (${po.lines.length} line(s))</td>
    <td class="num">${po.totalUnits.toLocaleString()} units</td><td></td>
    <td class="num">${money(po.totalCost)}</td></tr>` : '';

  els.poBody.querySelectorAll('.qty-input').forEach((input) => {
    input.addEventListener('change', () => {
      const qty = Number(input.value);
      if (!Number.isFinite(qty) || qty < 0) {
        showError(`Order quantity for ${input.dataset.sku} must be a non-negative number — reverted.`);
        renderPo();
        return;
      }
      showError('');
      state.qtyOverrides.set(input.dataset.sku, Math.round(qty));
      state.purchaseOrder = buildPurchaseOrder(state.analyses, state.qtyOverrides);
      state.summary = summarise(state.analyses, state.purchaseOrder);
      renderKpis();
      renderPo();
      // Keep keyboard focus on the edited field after re-render.
      document.querySelector(`.qty-input[data-sku="${CSS.escape(input.dataset.sku)}"]`)?.focus();
    });
  });
}

// ---------------------------------------------------------------- export
function download(filename, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------- events
els.loadSample.addEventListener('click', loadSample);
els.downloadSample.addEventListener('click', () => download('inventoryiq-sample.csv', sampleCsvText(), 'text/csv'));
els.loadPaste.addEventListener('click', () => {
  if (!els.paste.value.trim()) { showError('Paste some CSV first — or reload the bundled sample.'); return; }
  loadCsvText(els.paste.value, 'Pasted CSV');
});
els.file.addEventListener('change', async () => {
  const file = els.file.files?.[0];
  if (!file) return;
  loadCsvText(await file.text(), `Uploaded file: ${file.name}`);
  els.file.value = '';
});
[els.serviceLevel, els.horizon, els.seasonal].forEach((el) => el.addEventListener('change', recompute));
els.chartSku.addEventListener('change', renderChart);
els.filter.addEventListener('input', renderTable);
els.flagFilter.addEventListener('change', renderTable);
els.resetPo.addEventListener('click', () => { state.qtyOverrides.clear(); recompute(); });
els.exportPo.addEventListener('click', () => download('inventoryiq-purchase-order.csv', buildPoCsv(state.purchaseOrder), 'text/csv'));
els.exportReport.addEventListener('click', () => download('inventoryiq-planning-report.md', buildMarkdownReport({
  analyses: state.analyses,
  purchaseOrder: state.purchaseOrder,
  summary: state.summary,
  options: options(),
  datasetLabel: state.datasetLabel,
}), 'text/markdown'));

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(renderChart, 150);
});

loadSample();
