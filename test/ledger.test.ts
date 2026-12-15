import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
	effectiveCost,
	modelBreakdown,
	queryRows,
	startOfLocalDay,
	summarize,
	type LedgerRow,
} from "../src/ledger.ts";

function ledgerDb(): Database {
	const db = new Database(":memory:");
	db.run(`
		CREATE TABLE messages (
			timestamp INTEGER NOT NULL,
			provider TEXT NOT NULL,
			model TEXT NOT NULL,
			input_tokens INTEGER NOT NULL,
			output_tokens INTEGER NOT NULL,
			cache_read_tokens INTEGER NOT NULL,
			cache_write_tokens INTEGER NOT NULL,
			cost_total REAL NOT NULL,
			cost_unpriced INTEGER NOT NULL
		)
	`);
	return db;
}

function insert(db: Database, timestamp: number, provider = "deepseek", cost = 1): void {
	db.run("INSERT INTO messages VALUES (?, ?, 'deepseek-flash', 100, 50, 1000, 0, ?, 0)", [
		timestamp,
		provider,
		cost,
	]);
}

const row = (timestamp: number, overrides: Partial<LedgerRow> = {}): LedgerRow => ({
	timestamp,
	model: "deepseek-flash",
	input: 100,
	output: 50,
	cacheRead: 1000,
	cacheWrite: 0,
	cost: 1,
	unpriced: false,
	...overrides,
});

describe("OMP DeepSeek ledger", () => {
	test("queries only direct DeepSeek rows in range", () => {
		const db = ledgerDb();
		insert(db, Date.parse("2026-12-10T06:00:00Z"));
		insert(db, Date.parse("2026-12-10T07:00:00Z"));
		insert(db, Date.parse("2026-12-10T08:00:00Z"), "mistral-vibe");
		const rows = queryRows(
			db,
			Date.parse("2026-12-10T06:30:00Z"),
			Date.parse("2026-12-10T08:00:00Z"),
		);
		expect(rows).toHaveLength(1);
		expect(rows[0]!.timestamp).toBe(Date.parse("2026-12-10T07:00:00Z"));
		db.close();
	});

	test("halves DeepSeek's recorded peak cost on a Chinese weekday holiday", () => {
		const holidayPeak = row(Date.parse("2026-10-01T02:00:00Z"));
		const holidayOffPeak = row(Date.parse("2026-10-01T04:30:00Z"));
		const weekendPeak = row(Date.parse("2026-12-12T02:00:00Z"));
		const normalPeak = row(Date.parse("2026-12-10T02:00:00Z"));

		expect(effectiveCost(holidayPeak)).toBe(0.5);
		expect(effectiveCost(holidayOffPeak)).toBe(1);
		expect(effectiveCost(weekendPeak)).toBe(1);
		expect(effectiveCost(normalPeak)).toBe(1);
	});

	test("summarizes windows, cache reads, and holiday discounts", () => {
		const rows = [
			row(Date.parse("2026-12-10T06:00:00Z")),
			row(Date.parse("2026-12-10T04:30:00Z")),
			row(Date.parse("2026-10-01T02:00:00Z")),
			row(Date.parse("2026-10-01T04:30:00Z")),
		];
		const totals = summarize(rows);
		expect(totals.requests).toBe(4);
		expect(totals.input).toBe(400);
		expect(totals.output).toBe(200);
		expect(totals.cacheRead).toBe(4000);
		expect(totals.cost).toBeCloseTo(3.5, 10);

		const windowed = summarize(rows, Date.parse("2026-12-10T05:00:00Z"), Date.parse("2026-12-11T00:00:00Z"));
		expect(windowed.requests).toBe(1);
		expect(windowed.cost).toBe(1);
	});

	test("groups spend by model", () => {
		const rows = [
			row(Date.parse("2026-12-10T06:00:00Z"), { model: "deepseek-flash", cost: 0.5 }),
			row(Date.parse("2026-12-10T06:01:00Z"), { model: "deepseek-v4-pro", cost: 0.25 }),
		];
		const byModel = modelBreakdown(rows);
		expect(byModel.get("deepseek-flash")!.cost).toBe(0.5);
		expect(byModel.get("deepseek-v4-pro")!.cost).toBe(0.25);
	});

	test("startOfLocalDay returns local midnight", () => {
		const start = startOfLocalDay(Date.parse("2026-12-10T06:04:00Z"));
		const date = new Date(start);
		expect(date.getHours()).toBe(0);
		expect(date.getMinutes()).toBe(0);
		expect(date.getSeconds()).toBe(0);
	});
});
