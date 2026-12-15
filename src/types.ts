/**
 * The subset of OMP's extension API this plugin uses.
 *
 * The host passes the real `ExtensionAPI` object at runtime; keeping the
 * surface local means the plugin has no build-time dependency on the 66 MB
 * `@oh-my-pi/pi-coding-agent` package. Every member below is documented in
 * OMP's `docs/extensions.md`.
 */

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface UsageCredential {
	type: string;
	apiKey?: string;
}

export interface UsageFetchParams {
	provider: string;
	credential: UsageCredential;
	signal?: AbortSignal;
}

export interface UsageFetchContext {
	fetch: FetchLike;
}

export type UsageUnit = "percent" | "tokens" | "requests" | "credits" | "usd" | "minutes" | "bytes" | "unknown";

export type UsageStatus = "ok" | "warning" | "exhausted" | "unknown";

export interface UsageScope {
	provider: string;
	modelId?: string;
	windowId?: string;
}

export interface UsageWindow {
	id: string;
	label: string;
	durationMs?: number;
	resetsAt?: number;
	resetLabel?: string;
}

export interface UsageAmount {
	used?: number;
	limit?: number;
	remaining?: number;
	usedFraction?: number;
	remainingFraction?: number;
	unit: UsageUnit;
}

export interface UsageLimit {
	id: string;
	label: string;
	scope: UsageScope;
	window?: UsageWindow;
	amount: UsageAmount;
	status?: UsageStatus;
	notes?: string[];
}

export interface UsageReport {
	provider: string;
	fetchedAt: number;
	limits: UsageLimit[];
	notes?: string[];
	metadata?: Record<string, unknown>;
}

export interface UsageProvider {
	id: string;
	cacheVersion?: number;
	supports?(params: UsageFetchParams): boolean;
	fetchUsage(params: UsageFetchParams, ctx: UsageFetchContext): Promise<UsageReport | null>;
}

/** The pricing fields OMP's model catalog exposes. */
export interface TimeBasedCost {
	offPeakMultiplier?: number;
	peakWindows?: Array<{ weekdays: number[]; startMinute: number; endMinute: number }>;
}

export interface ModelCost {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite?: number;
	timeBased?: TimeBasedCost;
}

export interface ModelRef {
	provider: string;
	id: string;
	name?: string;
	cost?: ModelCost;
}

export interface ExtensionUi {
	notify(message: string, level?: "info" | "warning" | "error"): void;
	setStatus(key: string, text: string | undefined): void;
}

export interface ExtensionContext {
	mode: string;
	model?: ModelRef;
	models?: {
		current(): ModelRef | undefined;
		list(): readonly ModelRef[];
	};
	modelRegistry?: {
		authStorage?: {
			keys: {
				get(provider: string): Promise<string | undefined>;
			};
		};
	};
	ui: ExtensionUi;
	agent?: { kind: "main" | "sub"; id?: string; name?: string };
	sessionManager?: { getSessionId(): string };
	setInterval(fn: () => void, ms: number): unknown;
	clearTimer?(handle: unknown): void;
}

export interface ExtensionCommand {
	description: string;
	handler(args: string, ctx: ExtensionContext): Promise<void> | void;
}

export interface CustomMessage {
	customType: string;
	content: string;
	display?: boolean;
	excludeFromContext?: boolean;
	attribution?: "user" | "agent";
}

export interface ExtensionApi {
	registerProvider(name: string, config: { usage: UsageProvider }): void;
	registerCommand(name: string, command: ExtensionCommand): void;
	on(event: string, handler: (event: unknown, ctx: ExtensionContext) => unknown): void;
	sendMessage(message: CustomMessage, options?: { triggerTurn?: boolean }): void;
}
