import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DeepSeekBalance } from "../src/balance.ts";
import { createDeepSeekExtension } from "../src/extension.ts";
import type {
	CustomMessage,
	ExtensionApi,
	ExtensionCommand,
	ExtensionContext,
	ModelRef,
	UsageFetchContext,
	UsageFetchParams,
	UsageLimit,
	UsageProvider,
} from "../src/types.ts";

const NOW = Date.parse("2026-12-10T06:04:00Z");
const tmp = mkdtempSync(path.join(os.tmpdir(), "deepseek-cost-omp-"));
const statsPath = path.join(tmp, "stats.db");
mkdirSync(path.join(tmp, "agent"));

function createMessagesTable(database: Database): void {
	database.run(`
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
}

const db = new Database(statsPath);
createMessagesTable(db);
db.run("INSERT INTO messages VALUES (?, 'deepseek', 'deepseek-flash', 1000, 500, 9000, 0, 0.42, 0)", [
	NOW - 60_000,
]);
db.close();

const emptyStatsPath = path.join(tmp, "empty-stats.db");
const emptyDb = new Database(emptyStatsPath);
createMessagesTable(emptyDb);
emptyDb.close();

afterAll(() => {
	rmSync(tmp, { recursive: true, force: true });
});

const fakeBalance: DeepSeekBalance = {
	isAvailable: true,
	infos: [{ currency: "USD", total: 12.5, granted: 2.5, toppedUp: 10 }],
};

interface Harness {
	providers: Map<string, { usage: UsageProvider }>;
	commands: Map<string, ExtensionCommand>;
	handlers: Map<string, Array<(event: unknown, ctx: ExtensionContext) => unknown>>;
	messages: CustomMessage[];
	statuses: Map<string, string | undefined>;
	notifications: string[];
	timers: Array<() => void>;
	clearedTimers: unknown[];
}

function harness(overrides: { statsPath?: string } = {}) {
	const state: Harness = {
		providers: new Map(),
		commands: new Map(),
		handlers: new Map(),
		messages: [],
		statuses: new Map(),
		notifications: [],
		timers: [],
		clearedTimers: [],
	};

	const pi: ExtensionApi = {
		registerProvider(name, config) {
			state.providers.set(name, config);
		},
		registerCommand(name, command) {
			state.commands.set(name, command);
		},
		on(event, handler) {
			const list = state.handlers.get(event) ?? [];
			list.push(handler);
			state.handlers.set(event, list);
		},
		sendMessage(message) {
			state.messages.push(message);
		},
	};

	const model: ModelRef = {
		provider: "deepseek",
		id: "deepseek-flash",
		cost: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 },
	};
	const ctx: ExtensionContext = {
		mode: "tui",
		model,
		models: {
			current: () => model,
			list: () => [model],
		},
		modelRegistry: { authStorage: { keys: { get: async () => "sk-test" } } },
		ui: {
			notify: message => state.notifications.push(message),
			setStatus: (key, text) => state.statuses.set(key, text),
		},
		agent: { kind: "main" },
		sessionManager: { getSessionId: () => "session-1" },
		setInterval: (fn: () => void) => {
			state.timers.push(fn);
			return state.timers.length;
		},
		clearTimer: handle => {
			state.clearedTimers.push(handle);
		},
	};

	createDeepSeekExtension(pi, {
		now: () => NOW,
		statsPath: overrides.statsPath ?? statsPath,
		fetchBalance: async () => ({ balance: fakeBalance }),
	});

	return { state, ctx };
}

function fire(state: Harness, event: string, ctx: ExtensionContext): void {
	for (const handler of state.handlers.get(event) ?? []) handler({}, ctx);
}

describe("DeepSeek OMP extension", () => {
	test("registers the usage provider and commands", () => {
		const { state } = harness();
		expect(state.providers.has("deepseek")).toBe(true);
		expect(state.commands.has("deepseek")).toBe(true);
		expect(state.commands.has("deepseek-status")).toBe(true);
	});

	test("sets a peak status segment and renders the report", async () => {
		const { state, ctx } = harness();
		fire(state, "session_start", ctx);
		expect(state.statuses.get("deepseek")).toBe("DS PEAK · 3h 56m left");

		await state.commands.get("deepseek")!.handler("", ctx);
		const report = state.messages.at(-1)!.content;
		expect(report).toContain("Balance    $12.50");
		expect(report).toContain("Today      1 req");
		expect(report).toContain("$0.42 est");

		fire(state, "session_shutdown", ctx);
		expect(state.statuses.get("deepseek")).toBeUndefined();
	});

	test("usage provider reports balance and today/7d/30d spend", async () => {
		const { state } = harness();
		const provider = state.providers.get("deepseek")!.usage;
		const params: UsageFetchParams = {
			provider: "deepseek",
			credential: { type: "api_key", apiKey: "sk-test" },
		};
		const fetchContext: UsageFetchContext = { fetch: async () => new Response("{}") };
		const report = await provider.fetchUsage(params, fetchContext);

		expect(report).not.toBeNull();
		const limits: UsageLimit[] = report!.limits;
		expect(limits.map(limit => limit.id)).toEqual([
			"deepseek:balance:usd",
			"deepseek:omp-spend-today",
			"deepseek:omp-spend-7d",
			"deepseek:omp-spend-30d",
		]);
		expect(limits.map(limit => limit.label)).toEqual([
			"Balance (USD)",
			"OMP spend today",
			"OMP spend 7d",
			"OMP spend 30d",
		]);
		for (const limit of limits.slice(1)) {
			expect(limit.amount).toMatchObject({ used: 0.42, unit: "usd" });
			expect(limit.notes?.[0]).toContain("1 req");
			expect(limit.window?.id).toBeTruthy();
		}
		expect(report!.notes).toContain(
			"PEAK at 06:04 UTC · off-peak starts 2026-12-10 10:00 UTC · peak Mon–Fri 01:00–04:00 & 06:00–10:00 UTC",
		);
	});

	test("usage provider omits empty spend rows", async () => {
		const { state } = harness({ statsPath: emptyStatsPath });
		const provider = state.providers.get("deepseek")!.usage;
		const params: UsageFetchParams = {
			provider: "deepseek",
			credential: { type: "api_key", apiKey: "sk-test" },
		};
		const fetchContext: UsageFetchContext = { fetch: async () => new Response("{}") };
		const report = await provider.fetchUsage(params, fetchContext);

		expect(report).not.toBeNull();
		expect(report!.limits.map(limit => limit.id)).toEqual(["deepseek:balance:usd"]);
		expect(report!.notes?.join(" ")).toContain("No OMP DeepSeek spend in 30d");
	});

	test("status command can hide the segment", () => {
		const { state, ctx } = harness();
		fire(state, "session_start", ctx);
		state.commands.get("deepseek-status")!.handler("off", ctx);
		expect(state.statuses.get("deepseek")).toBeUndefined();
		state.commands.get("deepseek-status")!.handler("bogus", ctx);
		expect(state.notifications.at(-1)).toContain("Usage: /deepseek-status");
	});

	test("always mode shows the segment on another provider", () => {
		const { state, ctx } = harness();
		const other: ExtensionContext = {
			...ctx,
			model: { provider: "mistral-vibe", id: "mistral-large-4-0" },
			models: { current: () => ({ provider: "mistral-vibe", id: "mistral-large-4-0" }), list: () => [] },
			sessionManager: { getSessionId: () => "session-2" },
		};
		fire(state, "session_start", other);
		expect(state.statuses.get("deepseek")).toBeUndefined();
		state.commands.get("deepseek-status")!.handler("always", other);
		expect(state.statuses.get("deepseek")).toBe("DS PEAK · 3h 56m left");
	});

	test("the status poll follows model switches", () => {
		const { state, ctx } = harness();
		fire(state, "session_start", ctx);
		expect(state.statuses.get("deepseek")).toBe("DS PEAK · 3h 56m left");

		const otherModel: ModelRef = { provider: "mistral-vibe", id: "mistral-large-4-0" };
		ctx.model = otherModel;
		ctx.models = { current: () => otherModel, list: () => [otherModel] };
		state.timers.at(-1)!();
		expect(state.statuses.get("deepseek")).toBeUndefined();

		const deepseekModel: ModelRef = { provider: "deepseek", id: "deepseek-flash" };
		ctx.model = deepseekModel;
		ctx.models = { current: () => deepseekModel, list: () => [deepseekModel] };
		state.timers.at(-1)!();
		expect(state.statuses.get("deepseek")).toBe("DS PEAK · 3h 56m left");
	});

	test("new sessions replace the old footer owner", () => {
		const { state, ctx } = harness();
		fire(state, "session_start", ctx);
		expect(state.statuses.get("deepseek")).toBe("DS PEAK · 3h 56m left");

		const second: ExtensionContext = {
			...ctx,
			sessionManager: { getSessionId: () => "session-2" },
		};
		fire(state, "session_start", second);
		fire(state, "session_shutdown", ctx);
		expect(state.statuses.get("deepseek")).toBe("DS PEAK · 3h 56m left");
	});

	test("session_switch clears the old timer and follows the new session", () => {
		const { state, ctx } = harness();
		fire(state, "session_start", ctx);
		expect(state.statuses.get("deepseek")).toBe("DS PEAK · 3h 56m left");
		expect(state.timers).toHaveLength(1);

		const otherModel: ModelRef = { provider: "mistral-vibe", id: "mistral-large-4-0" };
		const switched: ExtensionContext = {
			...ctx,
			model: otherModel,
			models: { current: () => otherModel, list: () => [otherModel] },
			sessionManager: { getSessionId: () => "session-2" },
		};
		fire(state, "session_switch", switched);
		expect(state.clearedTimers).toEqual([1]);
		expect(state.timers).toHaveLength(2);
		expect(state.statuses.get("deepseek")).toBeUndefined();

		const deepseekModel: ModelRef = { provider: "deepseek", id: "deepseek-flash" };
		switched.model = deepseekModel;
		switched.models = { current: () => deepseekModel, list: () => [deepseekModel] };
		fire(state, "turn_start", switched);
		expect(state.statuses.get("deepseek")).toBe("DS PEAK · 3h 56m left");
	});

	test("session_branch re-activates status on the new session", () => {
		const { state, ctx } = harness();
		fire(state, "session_start", ctx);
		expect(state.statuses.get("deepseek")).toBe("DS PEAK · 3h 56m left");

		const otherModel: ModelRef = { provider: "mistral-vibe", id: "mistral-large-4-0" };
		const branched: ExtensionContext = {
			...ctx,
			model: otherModel,
			models: { current: () => otherModel, list: () => [otherModel] },
			sessionManager: { getSessionId: () => "session-branch" },
		};
		fire(state, "session_branch", branched);
		expect(state.clearedTimers).toEqual([1]);
		expect(state.timers).toHaveLength(2);
		expect(state.statuses.get("deepseek")).toBeUndefined();

		const deepseekModel: ModelRef = { provider: "deepseek", id: "deepseek-flash" };
		branched.model = deepseekModel;
		branched.models = { current: () => deepseekModel, list: () => [deepseekModel] };
		fire(state, "turn_start", ctx);
		expect(state.statuses.get("deepseek")).toBeUndefined();
		fire(state, "turn_start", branched);
		expect(state.statuses.get("deepseek")).toBe("DS PEAK · 3h 56m left");
	});
});
