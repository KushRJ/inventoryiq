// Hand-rolled canvas chart — no chart library, no CDN.
// Draws one SKU's daily demand history, its forecast (dashed, amber),
// the average daily demand, and the reorder point level. The reorder point
// is a stock level (usually far above daily demand), so when it is off the
// demand scale it is drawn as a labelled marker at the top instead of
// squashing the demand lines — the caption under the chart states both numbers.

const COLORS = {
  history: '#5b9dff',
  forecast: '#f5b544', // amber — InventoryIQ's own accent variation
  avg: '#38d9a9',
  reorder: '#ff8a8a',
  grid: 'rgba(167,179,199,0.16)',
  text: '#a7b3c7',
};

export function drawSkuChart(canvas, analysis) {
  const dpr = window.devicePixelRatio || 1;
  const cssWidth = canvas.clientWidth || 900;
  const cssHeight = 320;
  canvas.width = cssWidth * dpr;
  canvas.height = cssHeight * dpr;
  canvas.style.height = `${cssHeight}px`;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssWidth, cssHeight);

  const pad = { top: 28, right: 16, bottom: 30, left: 48 };
  const plotW = cssWidth - pad.left - pad.right;
  const plotH = cssHeight - pad.top - pad.bottom;
  const history = analysis.values;
  const forecast = analysis.forecast;
  const totalPoints = history.length + forecast.length;
  const demandMax = Math.max(...history, ...forecast, analysis.avgDailyDemand, 1);
  const ropOnScale = analysis.reorderPoint <= demandMax * 1.4;
  const yMax = (ropOnScale ? Math.max(demandMax, analysis.reorderPoint) : demandMax) * 1.12;

  const x = (i) => pad.left + (totalPoints <= 1 ? plotW / 2 : (i / (totalPoints - 1)) * plotW);
  const y = (v) => pad.top + plotH - (v / yMax) * plotH;

  ctx.font = '11px system-ui, sans-serif';

  // Gridlines + y labels (daily units)
  ctx.strokeStyle = COLORS.grid;
  ctx.fillStyle = COLORS.text;
  ctx.lineWidth = 1;
  for (let g = 0; g <= 4; g += 1) {
    const value = (yMax / 4) * g;
    const gy = y(value);
    ctx.beginPath(); ctx.moveTo(pad.left, gy); ctx.lineTo(pad.left + plotW, gy); ctx.stroke();
    ctx.textAlign = 'right';
    ctx.fillText(String(Math.round(value)), pad.left - 6, gy + 3);
  }
  ctx.textAlign = 'left';
  ctx.fillText('units / day', pad.left, 14);

  // X labels: first history date, forecast start, horizon end
  const firstDate = analysis.history[0]?.date ?? '';
  const lastDate = analysis.history[analysis.history.length - 1]?.date ?? '';
  ctx.textAlign = 'left';
  ctx.fillText(firstDate, pad.left, cssHeight - 10);
  ctx.textAlign = 'center';
  ctx.fillText(`history ends ${lastDate}`, x(history.length - 1), cssHeight - 10);
  ctx.textAlign = 'right';
  ctx.fillText(`+${forecast.length}d forecast`, pad.left + plotW, cssHeight - 10);

  const line = (points, color, dashed = false, width = 2) => {
    if (!points.length) return;
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dashed ? [6, 4] : []);
    points.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
    ctx.stroke();
    ctx.setLineDash([]);
  };

  // Average daily demand
  line([[pad.left, y(analysis.avgDailyDemand)], [pad.left + plotW, y(analysis.avgDailyDemand)]], COLORS.avg, true, 1.25);
  ctx.fillStyle = COLORS.avg;
  ctx.textAlign = 'left';
  ctx.fillText(`avg ${analysis.avgDailyDemand.toFixed(1)}/day`, pad.left + 4, y(analysis.avgDailyDemand) - 5);

  // Reorder point level (stock units — see header note)
  ctx.fillStyle = COLORS.reorder;
  if (ropOnScale) {
    line([[pad.left, y(analysis.reorderPoint)], [pad.left + plotW, y(analysis.reorderPoint)]], COLORS.reorder, true, 1.5);
    ctx.textAlign = 'right';
    ctx.fillText(`reorder point ${Math.round(analysis.reorderPoint)} units`, pad.left + plotW - 4, y(analysis.reorderPoint) - 5);
  } else {
    const my = pad.top + 6;
    line([[pad.left, my], [pad.left + plotW, my]], COLORS.reorder, true, 1.5);
    ctx.textAlign = 'right';
    ctx.fillText(`▲ reorder point ${Math.round(analysis.reorderPoint)} units (stock level, off demand scale)`, pad.left + plotW - 4, my + 14);
  }

  // History, then forecast continuing from the last observed point
  line(history.map((v, i) => [x(i), y(v)]), COLORS.history);
  const forecastPoints = [
    [x(history.length - 1), y(history[history.length - 1] ?? 0)],
    ...forecast.map((v, i) => [x(history.length + i), y(v)]),
  ];
  line(forecastPoints, COLORS.forecast, true, 2.5);

  // Legend
  const legend = [
    [COLORS.history, 'History'],
    [COLORS.forecast, `Forecast (${forecast.length}d)`],
    [COLORS.avg, 'Avg daily demand'],
    [COLORS.reorder, 'Reorder point'],
  ];
  let lx = pad.left + 90;
  ctx.textAlign = 'left';
  for (const [color, label] of legend) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.moveTo(lx, 10); ctx.lineTo(lx + 18, 10); ctx.stroke();
    ctx.fillStyle = COLORS.text;
    ctx.fillText(label, lx + 22, 14);
    lx += 22 + ctx.measureText(label).width + 18;
    if (lx > cssWidth - 120) break;
  }
}
