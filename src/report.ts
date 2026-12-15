import os from "node:os";
import path from "node:path";
import { formatCurrency, type DeepSeekBalance } from "./balance.ts";
import {
	modelBreakdown,
	startOfLocalDay,
	summarize,
	type LedgerRow,
	type LedgerTotals,
} from "./ledger.ts";
import { formatDuration, peakState, PEAK_WINDOWS_UTC } from "./schedule.ts";
import type { ModelRef } from "./types.ts";

const DAY_MS = 86_400_000;

export interface ReportInput {
	now: number;
	balance: DeepSeekBalance | null;
	balanceError?: string;
	keyAvailable: boolean;
	rows: LedgerRow[];
	statsError?: string;
	models?: readonly ModelRef[];
	currentModel?: ModelRef;
	statsPath?: string;
}

function pad2(value: number): string {
	return value < 10 ? `0${value}` : String(value);
}

function utcClock(ms: number): string {
	const date = new Date(ms);
	return `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())} UTC`;
}

function localClock(ms: number): string {
	return new Intl.DateTimeFormat("en-US", {
		hour: "2-digit",
		minute: "2-digit",
		timeZoneName: "short",
	}).format(new Date(ms));
}

function localWhen(ms: number): string {
	return new Intl.DateTimeFormat("en-US", {
		weekday: "short",
		hour: "2-digit",
		minute: "2-digit",
		timeZoneName: "short",
	}).format(new Date(ms));
}

export function formatUsd(value: number): string {
	if (!Number.isFinite(value) || value === 0) return "$0.00";
	const decimals = Math.abs(value) >= 0.0001 ? 4 : 6;
	const text = value.toFixed(decimals).replace(/0+$/, "").replace(/\.$/, "");
	return `$${text}`;
}

function formatRate(value: number): string {
	if (!Number.isFinite(value)) return "$0";
	const digits = value >= 0.1 ? 2 : value >= 0.01 ? 3 : 4;
	return `$${value.toFixed(digits)}/M`;
}

function formatInteger(value: number): string {
	return Math.round(value).toLocaleString("en-US");
}

function formatTokens(value: number): string {
	if (!Number.isFinite(value) || value <= 0) return "0";
	if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
	if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
	if (value >= 1e3) return `${(value / 1e3).toFixed(1)}k`;
	return String(Math.round(value));
}

function localWindowLine(now: number): string | undefined {
	if (new Date(now).getTimezoneOffset() === 0) return undefined;
	const date = new Date(now);
	const base = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
	const [firstStart, firstEnd] = PEAK_WINDOWS_UTC[0]!;
	const [secondStart, secondEnd] = PEAK_WINDOWS_UTC[1]!;
	const at = (minute: number) => localClock(base + minute * 60_000);
	return `${at(firstStart)}–${at(firstEnd)} & ${at(secondStart)}–${at(secondEnd)}`;
}

function pricingLines(now: number): string[] {
	const state = peakState(now);
	const next = state.next;
	const change = state.peak ? "off-peak" : "peak";
	const label = state.peak
		? "PEAK now, full price"
		: state.holiday
			? "OFF-PEAK now, CN public holiday"
			: "OFF-PEAK now, 50% price";
	const nextText =
		new Date(now).getTimezoneOffset() === 0
			? utcClock(next.at)
			: `${localWhen(next.at)} (${utcClock(next.at)})`;
	const lines = [`Pricing    ${label} · ${change} starts ${nextText} · in ${formatDuration(next.at - now)}`];
	const windows = localWindowLine(now);
	if (windows) lines.push(`Local      ${windows}`);
	lines.push("Schedule   Mon–Fri 01:00–04:00 & 06:00–10:00 UTC · weekends & CN holidays off-peak");
	return lines;
}

function balanceLines(input: ReportInput): string[] {
	if (!input.keyAvailable) {
		return ["Balance    unavailable · no DeepSeek API key in OMP (run /login deepseek)"];
	}
	if (input.balanceError) {
		return [`Balance    unavailable · ${input.balanceError}`];
	}
	if (!input.balance) {
		return ["Balance    unavailable"];
	}

	return input.balance.infos.map(info => {
		const credits: string[] = [];
		if (info.toppedUp > 0) credits.push(`topped up ${formatCurrency(info.toppedUp, info.currency)}`);
		if (info.granted > 0) credits.push(`granted ${formatCurrency(info.granted, info.currency)}`);
		const parts = [
			credits.length > 0
				? `${formatCurrency(info.total, info.currency)} (${credits.join(", ")})`
				: formatCurrency(info.total, info.currency),
		];
		if (!input.balance!.isAvailable) parts.push("account unavailable");
		parts.push(`checked ${localClock(input.now)}`);
		return `Balance    ${parts.join(" · ")}`;
	});
}

export function formatLedgerWindow(totals: LedgerTotals): string {
	if (totals.requests === 0) return "0 req";
	const cachedInput = totals.cacheRead / Math.max(1, totals.input + totals.cacheRead);
	return `${formatInteger(totals.requests)} req · ${formatTokens(totals.input + totals.cacheRead)} in (${Math.round(
		cachedInput * 100,
	)}% cached) · ${formatTokens(totals.output)} out`;
}

function totalsLine(totals: LedgerTotals): string {
	if (totals.requests === 0) return "0 req";
	const unpriced = totals.unpriced > 0 ? ` · ${formatInteger(totals.unpriced)} unpriced` : "";
	return `${formatLedgerWindow(totals)} · ${formatUsd(totals.cost)} est${unpriced}`;
}

function spendLines(input: ReportInput): string[] {
	if (input.statsError) return [`Spend      unavailable · ${input.statsError}`];

	const now = input.now;
	const monthStart = now - 30 * DAY_MS;
	const lines = [
		`Today      ${totalsLine(summarize(input.rows, startOfLocalDay(now), now + 1))}`,
		`Last 7d    ${totalsLine(summarize(input.rows, now - 7 * DAY_MS, now + 1))}`,
		`Last 30d   ${totalsLine(summarize(input.rows, monthStart, now + 1))}`,
	];

	const byModel = modelBreakdown(input.rows, monthStart, now + 1);
	if (byModel.size > 1) {
		const parts = [...byModel.entries()]
			.filter(([, totals]) => totals.cost > 0)
			.sort((a, b) => b[1].cost - a[1].cost)
			.slice(0, 3)
			.map(([model, totals]) => `${model} ${formatUsd(totals.cost)}`);
		if (parts.length > 0) lines.push(`Models     ${parts.join(" · ")}`);
	}
	return lines;
}

function rateLines(input: ReportInput): string[] {
	const priced = (input.models ?? []).filter(model => model.provider === "deepseek" && model.cost);
	if (priced.length === 0) return [];

	const preferredIds = [input.currentModel?.id, "deepseek-flash", "deepseek-v4-pro"].filter(
		(id): id is string => Boolean(id),
	);
	const preferred = [...new Set(preferredIds)]
		.map(id => priced.find(model => model.id === id))
		.filter((model): model is ModelRef => model !== undefined);
	const selected = (preferred.length > 0 ? preferred : priced).slice(0, 2);

	return selected.map(model => {
		const cost = model.cost!;
		const multiplier = cost.timeBased?.offPeakMultiplier ?? 0.5;
		return `Rate       ${model.id}: in ${formatRate(cost.input)} · hit ${formatRate(cost.cacheRead)} · out ${formatRate(
			cost.output,
		)} (peak; off-peak ×${multiplier})`;
	});
}

function shortenHome(file: string): string {
	const home = os.homedir();
	return file.startsWith(`${home}${path.sep}`) ? `~${file.slice(home.length)}` : file;
}

function scopeLines(input: ReportInput): string[] {
	const lines = [
		"Scope      spend = OMP ledger for the direct deepseek provider on this machine",
		"           balance = GET api.deepseek.com/user/balance",
	];
	if (input.statsPath) lines.push(`Ledger     ${shortenHome(input.statsPath)}`);
	return lines;
}

export function buildReport(input: ReportInput): string {
	const lines = [
		"DeepSeek API · balance, local spend, pricing window",
		...pricingLines(input.now),
		...balanceLines(input),
		...spendLines(input),
		...rateLines(input),
		...scopeLines(input),
		"Tip        /deepseek-status auto|always|off controls the footer segment",
	];
	return lines.join("\n");
}
