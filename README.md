# InventoryIQ

**Demand & reorder planner in your browser.** Drop in daily sales per SKU and InventoryIQ
forecasts demand, computes safety stock and reorder points for your chosen service level,
flags stock-out and dead-stock risk, classifies SKUs ABC, and drafts an editable
purchase order you can export as CSV or a Markdown planning report.

> **Classical forecasting in your browser — no server, no API keys.** Everything runs
> client-side in vanilla JavaScript. Your data never leaves the tab. No ML/LLM claims:
> a moving-average + linear-trend blend (or weekly seasonal-naive) and textbook formulas.

Part of [Kush Jain's portfolio](https://kushrj.github.io) — Data Scientist working on
GenAI, search/NLP and reporting/operations automation. InventoryIQ is the zero-cost,
static-site distillation of the demand-planning loop that usually lives in a fragile
spreadsheet: forecast → safety stock → reorder point → purchase order.

## The problem

Small retailers and ops teams typically plan reorders by gut feel or a spreadsheet that
one person understands. The failure modes are expensive in both directions: stock-outs
on fast movers (lost sales, expedited freight) and cash quietly rotting in dead stock.
The maths that prevents both — demand variability, lead time, service level, safety
stock, reorder point — is well understood and entirely classical. It just needs to be
applied consistently to every SKU, every week. InventoryIQ does that in one static page.

## Features

- **Bring your own data** — upload or paste a CSV (`sku,date,units,stock,lead_time_days,unit_cost`,
  one row per SKU per day; header aliases accepted, quoted fields supported), or explore the
  bundled deterministic sample: 12 fictional SKUs × 90 days with rising/falling trends,
  weekly seasonality, 5 SKUs at/below their reorder point and 2 dead-stock lines.
  Sample CSV is downloadable so you can see the exact format.
- **Per-SKU demand forecast** — next 14 or 30 days via a 50/50 blend of the 14-day moving
  average and a least-squares linear trend (clamped at zero), with a weekly
  seasonal-naive toggle (repeat the last 7 days) for weekday/weekend-driven demand.
- **Safety stock & reorder point** — `safety stock = z × σ_daily × √lead time` at
  90/95/99% service level (z = 1.28/1.64/2.33); `reorder point = avg daily demand ×
  lead time + safety stock`. Plus average daily demand, demand σ, and days of cover.
- **Risk & dead-stock flags** — high risk when days of cover ≤ lead time (you could stock
  out before a delivery lands), medium at/below the reorder point, low otherwise;
  dead stock when cover exceeds 180 days.
- **ABC classification** — by demand-value share (units × unit cost, an honest
  revenue-share proxy since the input has no selling price): A up to ~70% of value,
  B to ~90%, C the rest.
- **Dashboard** — KPI cards (SKUs at risk, dead-stock value, suggested PO value, average
  days of cover), a hand-rolled canvas chart per SKU (history + dashed forecast + average
  demand + reorder-point level, with a text alternative), and a sortable/filterable SKU table.
- **Suggested purchase order** — SKUs at/below their reorder point with
  `qty = ceil(forecast horizon demand + safety stock − stock on hand)`, unit/line costs
  and totals. Quantities are **editable**; totals and exports follow your edits, with a
  one-click reset to suggested.
- **Export** — PO as CSV (with TOTAL row) and a full Markdown planning report (headline
  numbers, per-SKU plan, PO, method and limitations), generated locally as downloads.
- **Production polish** — validation with friendly errors (missing columns, unclosed
  quotes, bad dates/negative units skipped with per-line warnings), empty states,
  responsive layout, keyboard-accessible controls with labels, focus styles,
  `aria-live` status, semantic HTML, sortable headers as real buttons.

### Sample headline numbers (95% service level, 30-day horizon)

5 of 12 SKUs at/below their reorder point (4 high risk), suggested PO of 5 lines /
2,734 units / **$73,468.50**, dead stock **$27,120** across 2 SKUs (Desk Lamp at
200 days of cover, Legacy VGA Adapter at 497), average cover 68 days (skewed by the
dead stock — which is exactly the point of flagging it).

## Input format

```csv
sku,date,units,stock,lead_time_days,unit_cost
SKU-1001 USB-C Cable,2026-12-01,44,180,7,4.50
SKU-1001 USB-C Cable,2026-12-02,39,180,7,4.50
SKU-1002 Wireless Mouse,2026-12-01,27,520,10,18.00
```

- One row per SKU per day. `date` is `YYYY-MM-DD`; `units` is that day's demand/sales.
- `stock`, `lead_time_days` and `unit_cost` may repeat on every row — the most recent
  row per SKU is treated as its current snapshot.
- Header aliases are accepted (`item`, `units_sold`/`qty`, `on_hand`, `lead_time`,
  `cost`, …), quoted fields with embedded commas work, duplicate SKU+date rows are summed,
  and invalid rows are skipped with line-numbered warnings rather than failing the import.

## Honest technique notes

| Piece | Technique | Limitation |
| --- | --- | --- |
| Forecast (default) | 50/50 blend of 14-day moving average + OLS linear trend, clamped ≥ 0 | Assumes demand is roughly stationary apart from a linear trend; no promotions, price or assortment effects; no prediction intervals |
| Forecast (toggle) | Weekly seasonal-naive: repeat last 7 days | Captures weekday pattern, ignores trend entirely; one odd week repeats |
| Safety stock | z × σ × √lead time, σ = population std-dev of daily demand | Assumes roughly normal, independent daily demand and a **fixed** lead time — variable lead times need the fuller formula |
| ABC | Demand-value share (units × unit cost) | A revenue-share **proxy** — no selling price/margin in the input, so a high-cost slow mover can outrank a profitable one |
| PO quantity | Forecast horizon + safety stock − stock, rounded up | No pack sizes, MOQs, budgets, warehouse capacity or in-transit stock — a draft to review, not an order to send blind |
| CSV parsing | Hand-written state machine (quotes, `""` escapes, CRLF, BOM) | Comma delimiter only |

## Architecture

Pure logic is separated from DOM code so the planning maths is unit-testable in Node
with no browser and no build step.

```mermaid
flowchart LR
    subgraph Input
        A[CSV upload / paste] --> P
        B[Bundled sample data<br/>seeded, deterministic] --> P
    end
    subgraph Core["js/inventory-core.js — pure, tested"]
        P[parseInventoryCSV<br/>tolerant parser] --> AN[analyseAll<br/>forecast · σ · safety stock<br/>reorder point · risk · ABC]
        AN --> PO[buildPurchaseOrder<br/>editable overrides]
        PO --> SUM[summarise<br/>KPI headline]
        AN --> MD[buildMarkdownReport<br/>buildPoCsv]
    end
    subgraph UI["Browser UI"]
        APP[js/app.js<br/>DOM wiring, validation] --> CH[js/charts.js<br/>hand-rolled canvas]
        APP --> DOM[KPI cards · SKU table ·<br/>PO editor · export]
    end
    Core --> APP
```

```
inventoryiq/
├── index.html            # semantic page: data → settings → KPIs → chart → table → PO
├── css/styles.css        # dark portfolio theme, amber accent variation
├── js/
│   ├── inventory-core.js # pure planning maths + CSV + export (no DOM)
│   ├── sample-data.js    # seeded deterministic 12-SKU × 90-day sample
│   ├── charts.js         # hand-rolled canvas chart (no chart library)
│   └── app.js            # DOM wiring, validation, rendering, downloads
├── tests/
│   └── inventory-core.test.js  # 31 node --test tests
├── package.json          # type: module; test/start scripts; no dependencies
└── LICENSE               # MIT
```

## Run it

No build step, no dependencies, no keys. Either open `index.html` directly
(it works from `file://` — the sample data is generated in-page), or serve it:

```bash
npm start          # python3 -m http.server 8000 → http://localhost:8000
```

## Tests

```bash
npm test           # node --test — 31 tests, no test framework dependency
```

Coverage: CSV parser (quoted fields, CRLF/BOM, aliases, duplicate dates, invalid-row
warnings, structural errors), forecast maths on known series (constant, trending,
clamped decline, seasonal-naive + fallback), safety-stock/reorder-point formulas at
each service level, risk bands, dead-stock flag, ABC thresholds (including the
threshold-crossing and zero-value cases), PO generation/rounding/editable overrides,
PO CSV shape, summary counts, Markdown report shape, and the bundled sample's
determinism and headline numbers.

## Deploy (GitHub Pages, branch-based, zero cost)

1. Push this folder to a GitHub repo (e.g. `KushRJ/inventoryiq`) with `index.html` at the root.
2. In the repo: **Settings → Pages → Build and deployment → Source: Deploy from a branch**.
3. Branch: **`main`**, folder: **`/ (root)`**. Save.
4. The site publishes at `https://<user>.github.io/inventoryiq/` — no Actions workflow,
   no build, nothing to configure. (There are deliberately no `.github/` files.)

## Privacy

All computation happens in the browser tab. Uploaded/pasted CSVs are parsed locally,
exports are generated as local downloads, and the page makes **no network calls** —
no analytics, no fonts, no CDN. It works offline and from `file://`. Inventory and
cost data is commercially sensitive; it never leaves your machine.

## Limitations & production upgrade path

Honest limits of this static version, and what a production system would add:

- **Forecasting:** classical blend/seasonal-naive only. Production: per-SKU model
  selection with backtesting (e.g. ETS/ARIMA or gradient boosting with promo/price
  features), prediction intervals, and intermittent-demand methods (Croston) for slow movers.
- **Lead time:** treated as fixed. Production: lead-time variability in the safety-stock
  formula, supplier calendars, in-transit/open-PO netting.
- **Constraints:** no pack sizes, MOQs, budgets, shelf/warehouse capacity, or
  multi-location allocation. Production: constrained optimisation across SKUs and sites.
- **Data:** manual CSV in/out. Production: scheduled ingestion from ERP/POS APIs,
  data-quality checks, and write-back of approved POs.
- **ABC:** demand-value proxy. Production: margin-based classification with real
  selling prices, and service levels set per ABC class (e.g. A = 99%, C = 90%).
- **Collaboration:** single-user, single-tab, nothing persisted. Production: saved
  scenarios, approval workflow, audit trail of quantity edits.

## License

MIT — see [LICENSE](LICENSE).
