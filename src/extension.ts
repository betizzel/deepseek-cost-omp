import { getStatsDbPath } from "@oh-my-pi/pi-utils";
import { balanceLimits, fetchBalance, type DeepSeekBalance } from "./balance.ts";
import {
	readRows,
	startOfLocalDay,
	summarize,
	type LedgerRow,
} from "./ledger.ts";
import { buildReport, formatLedgerWindow } from "./report.ts";
import { peakState, statusText } from "./schedule.ts";
import type {
	ExtensionApi,
	ExtensionContext,
	ModelRef,
	UsageProvider,
} from "./types.ts";

const DAY_MS = 86_400_000;
const STATUS_INTERVAL_MS = 2_000;

type StatusMode = "auto" | "always" | "off";

interface SessionState {
	mode: StatusMode;
	timer: unknown;
	/** Last text handed to setStatus, so the 2s poll only redraws on change. */
	lastStatus?: string;
}

export interface ExtensionDeps {
	now?: () => number;
	fetchBalance?: typeof fetchBalance;
	statsPath?: string;
}

function errorMessage(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	return message.replace(/\s+/g, " ").slice(0, 180);
}

/** Absolute snapshot, since OMP can cache usage reports for five minutes. */
function pricingNote(now: number): string {
	const state = peakState(now);
	const change = state.peak ? "off-peak" : "peak";
	const label = state.holiday ? "OFF-PEAK (CN holiday)" : state.peak ? "PEAK" : "OFF-PEAK";
	const snapshot = new Date(now).toISOString().slice(11, 16);
	const nextIso = new Date(state.next.at).toISOString();
	const nextStamp = `${nextIso.slice(0, 10)} ${nextIso.slice(11, 16)} UTC`;
	return `${label} at ${snapshot} UTC · ${change} starts ${nextStamp} · peak Mon–Fri 01:00–04:00 & 06:00–10:00 UTC`;
}

function sessionKey(ctx: ExtensionContext): string {
	return ctx.sessionManager?.getSessionId() ?? "main";
}

export function createDeepSeekExtension(pi: ExtensionApi, deps: ExtensionDeps = {}): void {
	const statsPath = deps.statsPath ?? getStatsDbPath();
	const now = () => deps.now?.() ?? Date.now();
	const fetchDeepSeekBalance = deps.fetchBalance ?? fetchBalance;

	let active: { key: string; ctx: ExtensionContext; state: SessionState } | undefined;

	function updateStatus(): void {
		if (!active) return;
		const model = active.ctx.models?.current() ?? active.ctx.model;
		const relevant = model?.provider === "deepseek";
		const next =
			active.state.mode === "off" || (active.state.mode === "auto" && !relevant)
				? undefined
				: statusText(now());
		const key = next ?? "";
		if (active.state.lastStatus === key) return;
		active.state.lastStatus = key;
		active.ctx.ui.setStatus("deepseek", next);
	}

	function activate(ctx: ExtensionContext): void {
		const key = sessionKey(ctx);
		if (active?.key === key) {
			active.ctx = ctx;
			active.state.lastStatus = undefined;
			updateStatus();
			return;
		}
		const mode = active?.state.mode ?? "auto";
		if (active) {
			if (active.state.timer !== undefined) active.ctx.clearTimer?.(active.state.timer);
			active.ctx.ui.setStatus("deepseek", undefined);
		}
		const state: SessionState = { mode, timer: undefined };
		active = { key, ctx, state };
		state.timer = ctx.setInterval(() => {
			try {
				updateStatus();
			} catch {
				// Managed timers swallow throws; keep the callback safe anyway.
			}
		}, STATUS_INTERVAL_MS);
		updateStatus();
	}

	const usage: UsageProvider = {
		id: "deepseek",
		cacheVersion: 4,
		supports: params => params.provider === "deepseek" && params.credential.type === "api_key",
		async fetchUsage(params, usageContext) {
			const key = params.credential.apiKey;
			if (!key || params.signal?.aborted) return null;

			const result = await fetchDeepSeekBalance(key, {
				fetch: usageContext.fetch,
				signal: params.signal,
			});
			if (!result.balance) return null;

			const fetchedAt = now();
			const limits = balanceLimits(result.balance);
			const notes = [pricingNote(fetchedAt)];
			try {
				const monthStart = fetchedAt - 30 * DAY_MS;
				const rows = readRows(statsPath, monthStart, fetchedAt + 1);
				const windows = [
					{
						id: "deepseek:omp-spend-today",
						label: "OMP spend today",
						window: { id: "today", label: "Today" },
						totals: summarize(rows, startOfLocalDay(fetchedAt), fetchedAt + 1),
					},
					{
						id: "deepseek:omp-spend-7d",
						label: "OMP spend 7d",
						window: { id: "7d", label: "7d" },
						totals: summarize(rows, fetchedAt - 7 * DAY_MS, fetchedAt + 1),
					},
					{
						id: "deepseek:omp-spend-30d",
						label: "OMP spend 30d",
						window: { id: "30d", label: "30d" },
						totals: summarize(rows, monthStart, fetchedAt + 1),
					},
				];
				for (const bucket of windows) {
					if (bucket.totals.requests === 0) continue;
					limits.push({
						id: bucket.id,
						label: bucket.label,
						scope: { provider: "deepseek" },
						window: bucket.window,
						amount: { used: Number(bucket.totals.cost.toFixed(6)), unit: "usd" },
						status: "ok",
						notes: [formatLedgerWindow(bucket.totals)],
					});
				}
				if (windows[2]!.totals.requests === 0) notes.push("No OMP DeepSeek spend in 30d");
			} catch {
				notes.push("OMP ledger unavailable on this machine.");
			}

			return { provider: "deepseek", fetchedAt, limits, notes };
		},
	};
	pi.registerProvider("deepseek", { usage });

	pi.registerCommand("deepseek", {
		description: "Show DeepSeek API balance, local spend, and peak/off-peak pricing",
		handler: async (_args, ctx) => {
			const at = now();
			let key: string | undefined;
			try {
				key = await ctx.modelRegistry?.authStorage?.keys.get("deepseek");
			} catch {
				key = undefined;
			}

			let balance: DeepSeekBalance | null = null;
			let balanceError: string | undefined;
			if (key) {
				const result = await fetchDeepSeekBalance(key, {
					signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(15_000) : undefined,
				});
				balance = result.balance;
				balanceError = result.error;
			}

			let rows: LedgerRow[] = [];
			let statsError: string | undefined;
			try {
				rows = readRows(statsPath, at - 30 * DAY_MS, at + 1);
			} catch (error) {
				statsError = errorMessage(error);
			}

			let models: readonly ModelRef[] | undefined;
			let currentModel: ModelRef | undefined;
			try {
				models = ctx.models?.list();
				currentModel = ctx.models?.current() ?? ctx.model;
			} catch {
				models = undefined;
			}

			const text = buildReport({
				now: at,
				balance,
				balanceError,
				keyAvailable: Boolean(key),
				rows,
				statsError,
				models,
				currentModel,
				statsPath,
			});

			try {
				pi.sendMessage(
					{
						customType: "deepseek-usage",
						content: text,
						display: true,
						excludeFromContext: true,
						attribution: "user",
					},
					{ triggerTurn: false },
				);
			} catch {
				ctx.ui.notify(text, "info");
			}
		},
	});

	pi.registerCommand("deepseek-status", {
		description: "Control the DeepSeek peak/off-peak footer segment (auto|always|off)",
		handler: (args, ctx) => {
			const requested = args.trim().toLowerCase();
			if (requested !== "auto" && requested !== "always" && requested !== "off") {
				ctx.ui.notify("Usage: /deepseek-status auto|always|off", "info");
				return;
			}
			if (ctx.mode !== "tui") {
				ctx.ui.notify("The DeepSeek status segment needs the interactive TUI.", "warning");
				return;
			}

			activate(ctx);
			if (!active) return;
			active.state.mode = requested;
			updateStatus();
			ctx.ui.notify(`DeepSeek status segment: ${requested}`, "info");
		},
	});

	const onSessionActivate = (_event: unknown, ctx: ExtensionContext): void => {
		if (ctx.agent?.kind !== "main" || ctx.mode !== "tui") return;
		activate(ctx);
	};
	pi.on("session_start", onSessionActivate);
	pi.on("session_switch", onSessionActivate);
	pi.on("session_branch", onSessionActivate);

	pi.on("turn_start", (_event, ctx) => {
		if (active?.key === sessionKey(ctx)) updateStatus();
	});

	pi.on("session_shutdown", (_event, ctx) => {
		if (!active || active.key !== sessionKey(ctx)) return;
		if (active.state.timer !== undefined) active.ctx.clearTimer?.(active.state.timer);
		active.ctx.ui.setStatus("deepseek", undefined);
		active = undefined;
	});
}

export default function deepseekCostOmp(pi: ExtensionApi): void {
	createDeepSeekExtension(pi);
}
