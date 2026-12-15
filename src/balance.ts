/**
 * DeepSeek's only API-key-accessible account endpoint:
 * GET https://api.deepseek.com/user/balance
 *
 * Official usage/cost detail lives behind a platform web login token, not an
 * API key, so this plugin reports balance from the API and spend from OMP's
 * local ledger.
 */

import type { FetchLike, UsageLimit } from "./types.ts";

const BALANCE_URL = "https://api.deepseek.com/user/balance";
const DEFAULT_TIMEOUT_MS = 12_000;

export interface BalanceInfo {
	currency: string;
	total: number;
	granted: number;
	toppedUp: number;
}

export interface DeepSeekBalance {
	isAvailable: boolean;
	infos: BalanceInfo[];
}

export interface BalanceResult {
	balance: DeepSeekBalance | null;
	error?: string;
}

function finiteNumber(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	return undefined;
}

/** Parse the documented balance payload; null when it has no usable balance row. */
export function parseBalance(payload: unknown): DeepSeekBalance | null {
	if (!payload || typeof payload !== "object") return null;
	const record = payload as Record<string, unknown>;
	const rawInfos = record.balance_infos;
	if (!Array.isArray(rawInfos)) return null;

	const infos: BalanceInfo[] = [];
	for (const raw of rawInfos) {
		if (!raw || typeof raw !== "object") continue;
		const entry = raw as Record<string, unknown>;
		const currency = typeof entry.currency === "string" ? entry.currency.trim().toUpperCase() : "";
		const total = finiteNumber(entry.total_balance);
		if (!currency || total === undefined) continue;
		infos.push({
			currency,
			total,
			granted: finiteNumber(entry.granted_balance) ?? 0,
			toppedUp: finiteNumber(entry.topped_up_balance) ?? 0,
		});
	}
	if (infos.length === 0) return null;
	return { isAvailable: record.is_available !== false, infos };
}

/**
 * Fetch and parse the balance. Never throws and never includes the key in an
 * error string. `signal` is combined with a short timeout.
 */
export async function fetchBalance(
	apiKey: string,
	options: { fetch?: FetchLike; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<BalanceResult> {
	if (!apiKey) return { balance: null, error: "no API key" };
	if (options.signal?.aborted) return { balance: null, error: "aborted" };

	const fetchImpl: FetchLike = options.fetch ?? fetch;
	const controller = new AbortController();
	const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	const abortFromCaller = () => controller.abort();
	options.signal?.addEventListener("abort", abortFromCaller, { once: true });

	try {
		const response = await fetchImpl(BALANCE_URL, {
			method: "GET",
			headers: {
				Accept: "application/json",
				Authorization: `Bearer ${apiKey}`,
			},
			signal: controller.signal,
		});
		if (!response.ok) return { balance: null, error: `HTTP ${response.status}` };

		let payload: unknown;
		try {
			payload = await response.json();
		} catch {
			return { balance: null, error: "invalid JSON from balance endpoint" };
		}
		const balance = parseBalance(payload);
		return balance ? { balance } : { balance: null, error: "unexpected balance response" };
	} catch (error) {
		const name = error instanceof Error ? error.name : "";
		if (options.signal?.aborted) return { balance: null, error: "aborted" };
		if (name === "AbortError" || name === "TimeoutError") return { balance: null, error: "timed out" };
		const message = error instanceof Error ? error.message : String(error);
		return { balance: null, error: message.replace(/\s+/g, " ").slice(0, 160) };
	} finally {
		clearTimeout(timer);
		options.signal?.removeEventListener("abort", abortFromCaller);
	}
}

export function formatCurrency(value: number, currency: string): string {
	if (currency === "USD") return `$${value.toFixed(2)}`;
	return `${currency} ${value.toFixed(2)}`;
}

/** Normalize balance rows into OMP usage limits. */
export function balanceLimits(balance: DeepSeekBalance): UsageLimit[] {
	return balance.infos.map(info => {
		const exhausted = !balance.isAvailable || info.total <= 0;
		const notes: string[] = [];
		if (info.toppedUp > 0 || info.granted > 0) {
			const parts: string[] = [];
			if (info.toppedUp > 0) parts.push(`topped up ${formatCurrency(info.toppedUp, info.currency)}`);
			if (info.granted > 0) parts.push(`granted ${formatCurrency(info.granted, info.currency)}`);
			notes.push(parts.join(", "));
		}
		if (!balance.isAvailable) notes.push("DeepSeek reports this account as unavailable");

		return {
			id: `deepseek:balance:${info.currency.toLowerCase()}`,
			label: `Balance (${info.currency})`,
			scope: { provider: "deepseek" },
			window: { id: "balance", label: "Balance" },
			amount: { remaining: info.total, unit: info.currency === "USD" ? "usd" : "credits" },
			status: exhausted ? "exhausted" : "ok",
			...(notes.length > 0 ? { notes } : {}),
		} satisfies UsageLimit;
	});
}
