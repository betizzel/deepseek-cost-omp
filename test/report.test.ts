import { describe, expect, test } from "bun:test";
import os from "node:os";
import path from "node:path";
import { parseBalance } from "../src/balance.ts";
import type { LedgerRow } from "../src/ledger.ts";
import { buildReport } from "../src/report.ts";
import type { ModelRef } from "../src/types.ts";

const NOW = Date.parse("2026-12-10T06:04:00Z");
const ledgerPath = path.join(os.homedir(), ".omp", "stats.db");

const rows: LedgerRow[] = [
	{
		timestamp: NOW - 60_000,
		model: "deepseek-flash",
		input: 1_000,
		output: 500,
		cacheRead: 9_000,
		cacheWrite: 0,
		cost: 0.42,
		unpriced: false,
	},
];

const models: ModelRef[] = [
	{
		provider: "deepseek",
		id: "deepseek-flash",
		cost: {
			input: 0.3,
			output: 1.2,
			cacheRead: 0.006,
			cacheWrite: 0,
			timeBased: { offPeakMultiplier: 0.5 },
		},
	},
	{
		provider: "deepseek",
		id: "deepseek-v4-pro",
		cost: { input: 1.32, output: 3.96, cacheRead: 0.044, cacheWrite: 0 },
	},
];

const usdBalance = parseBalance({
	is_available: true,
	balance_infos: [{ currency: "USD", total_balance: "12.50", granted_balance: "2.50", topped_up_balance: "10.00" }],
});

describe("DeepSeek report", () => {
	test("shows balance, spend, peak pricing, and catalog rates", () => {
		const text = buildReport({
			now: NOW,
			balance: usdBalance,
			keyAvailable: true,
			rows,
			models,
			statsPath: ledgerPath,
		});

		expect(text).toContain("PEAK now, full price");
		expect(text).toContain("Balance    $12.50 (topped up $10.00, granted $2.50)");
		expect(text).toContain("Today      1 req · 10.0k in (90% cached) · 500 out · $0.42 est");
		expect(text).toContain("Rate       deepseek-flash: in $0.30/M · hit $0.0060/M · out $1.20/M");
		expect(text).toContain("Ledger     ~/.omp/stats.db");
	});

	test("switches to off-peak wording and marks a CN holiday", () => {
		const offPeak = buildReport({
			now: Date.parse("2026-12-10T10:00:00Z"),
			balance: null,
			keyAvailable: true,
			rows: [],
		});
		expect(offPeak).toContain("OFF-PEAK now, 50% price");

		const holiday = buildReport({
			now: Date.parse("2026-10-01T02:00:00Z"),
			balance: null,
			keyAvailable: true,
			rows: [],
		});
		expect(holiday).toContain("OFF-PEAK now, CN public holiday");
	});

	test("reports missing credentials and ledger errors separately", () => {
		const noKey = buildReport({
			now: NOW,
			balance: null,
			keyAvailable: false,
			rows: [],
		});
		expect(noKey).toContain("no DeepSeek API key in OMP");

		const noLedger = buildReport({
			now: NOW,
			balance: null,
			keyAvailable: true,
			rows: [],
			statsError: "ledger not found",
		});
		expect(noLedger).toContain("Spend      unavailable · ledger not found");
	});

	test("shows balance HTTP errors without a key", () => {
		const text = buildReport({
			now: NOW,
			balance: null,
			balanceError: "HTTP 401",
			keyAvailable: true,
			rows: [],
		});
		expect(text).toContain("Balance    unavailable · HTTP 401");
	});
});
