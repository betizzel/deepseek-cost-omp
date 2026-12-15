/**
 * Read OMP's local per-request ledger. OMP prices DeepSeek with its
 * `cost.timeBased` catalog metadata, so `cost_total` is already half price
 * off-peak. OMP does not know Chinese public holidays, so weekday peak rows on
 * a holiday are halved here.
 */

import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { isCnHoliday, isNominalPeak, OFF_PEAK_MULTIPLIER } from "./schedule.ts";

const PROVIDER = "deepseek";

export interface LedgerRow {
	timestamp: number;
	model: string;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	unpriced: boolean;
}

export interface LedgerTotals {
	requests: number;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	unpriced: number;
}

interface DbRow {
	timestamp: number;
	model: string;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	unpriced: number;
}

export function queryRows(db: Database, sinceMs: number, untilMs: number): LedgerRow[] {
	const statement = db.prepare(`
		SELECT timestamp,
		       model,
		       input_tokens AS input,
		       output_tokens AS output,
		       cache_read_tokens AS cacheRead,
		       cache_write_tokens AS cacheWrite,
		       cost_total AS cost,
		       cost_unpriced AS unpriced
		FROM messages
		WHERE provider = ?
		  AND timestamp >= ?
		  AND timestamp < ?
		ORDER BY timestamp
	`);
	const rows = statement.all(PROVIDER, sinceMs, untilMs) as DbRow[];
	return rows.map(row => ({
		timestamp: Number(row.timestamp),
		model: String(row.model),
		input: Number(row.input),
		output: Number(row.output),
		cacheRead: Number(row.cacheRead),
		cacheWrite: Number(row.cacheWrite),
		cost: Number(row.cost),
		unpriced: Number(row.unpriced) !== 0,
	}));
}

export function readRows(dbPath: string, sinceMs: number, untilMs: number): LedgerRow[] {
	if (!existsSync(dbPath)) throw new Error(`ledger not found at ${dbPath}`);
	const db = new Database(dbPath, { readonly: true, create: false });
	try {
		db.run("PRAGMA busy_timeout = 1000");
		return queryRows(db, sinceMs, untilMs);
	} finally {
		db.close();
	}
}

/**
 * OMP's recorded cost, corrected for a DeepSeek weekday holiday where OMP
 * still applied peak rates.
 */
export function effectiveCost(row: LedgerRow): number {
	const cost = Number.isFinite(row.cost) ? Math.max(0, row.cost) : 0;
	if (isCnHoliday(row.timestamp) && isNominalPeak(row.timestamp)) {
		return cost * OFF_PEAK_MULTIPLIER;
	}
	return cost;
}

export function emptyTotals(): LedgerTotals {
	return {
		requests: 0,
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0,
		unpriced: 0,
	};
}

function addRow(totals: LedgerTotals, row: LedgerRow): void {
	totals.requests += 1;
	totals.input += row.input;
	totals.output += row.output;
	totals.cacheRead += row.cacheRead;
	totals.cacheWrite += row.cacheWrite;
	totals.cost += effectiveCost(row);
	if (row.unpriced) totals.unpriced += 1;
}

export function summarize(rows: readonly LedgerRow[], sinceMs = -Infinity, untilMs = Infinity): LedgerTotals {
	const totals = emptyTotals();
	for (const row of rows) {
		if (row.timestamp < sinceMs || row.timestamp >= untilMs) continue;
		addRow(totals, row);
	}
	return totals;
}

export function modelBreakdown(
	rows: readonly LedgerRow[],
	sinceMs = -Infinity,
	untilMs = Infinity,
): Map<string, LedgerTotals> {
	const byModel = new Map<string, LedgerTotals>();
	for (const row of rows) {
		if (row.timestamp < sinceMs || row.timestamp >= untilMs) continue;
		let totals = byModel.get(row.model);
		if (!totals) {
			totals = emptyTotals();
			byModel.set(row.model, totals);
		}
		addRow(totals, row);
	}
	return byModel;
}

/** Local midnight for the host's current time zone. */
export function startOfLocalDay(nowMs: number): number {
	const date = new Date(nowMs);
	date.setHours(0, 0, 0, 0);
	return date.getTime();
}
