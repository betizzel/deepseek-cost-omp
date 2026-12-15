import { describe, expect, test } from "bun:test";
import { balanceLimits, fetchBalance, parseBalance } from "../src/balance.ts";

describe("DeepSeek balance", () => {
	test("parses the documented payload", () => {
		const balance = parseBalance({
			is_available: true,
			balance_infos: [
				{
					currency: "CNY",
					total_balance: "110.00",
					granted_balance: "10.00",
					topped_up_balance: "100.00",
				},
			],
		});
		expect(balance).toEqual({
			isAvailable: true,
			infos: [{ currency: "CNY", total: 110, granted: 10, toppedUp: 100 }],
		});
	});

	test("rejects unusable payloads", () => {
		expect(parseBalance(null)).toBeNull();
		expect(parseBalance({})).toBeNull();
		expect(parseBalance({ balance_infos: [] })).toBeNull();
		expect(parseBalance({ balance_infos: [{ currency: "CNY" }] })).toBeNull();
		expect(parseBalance({ balance_infos: [{ total_balance: "10" }] })).toBeNull();
	});

	test("normalizes a USD balance into a usage limit", () => {
		const balance = parseBalance({
			is_available: true,
			balance_infos: [{ currency: "USD", total_balance: "12.50", granted_balance: "2.50", topped_up_balance: "10.00" }],
		})!;
		const limits = balanceLimits(balance);
		expect(limits).toHaveLength(1);
		expect(limits[0]).toMatchObject({
			id: "deepseek:balance:usd",
			label: "Balance (USD)",
			scope: { provider: "deepseek" },
			amount: { remaining: 12.5, unit: "usd" },
			status: "ok",
			notes: ["topped up $10.00, granted $2.50"],
		});
	});

	test("normalizes a non-USD balance into credits", () => {
		const balance = parseBalance({
			is_available: true,
			balance_infos: [{ currency: "CNY", total_balance: "110.00", granted_balance: "10.00", topped_up_balance: "100.00" }],
		})!;
		const limits = balanceLimits(balance);
		expect(limits).toHaveLength(1);
		expect(limits[0]).toMatchObject({
			id: "deepseek:balance:cny",
			label: "Balance (CNY)",
			scope: { provider: "deepseek" },
			amount: { remaining: 110, unit: "credits" },
			status: "ok",
			notes: ["topped up CNY 100.00, granted CNY 10.00"],
		});
	});

	test("marks an unavailable or empty account exhausted", () => {
		const unavailable = parseBalance({
			is_available: false,
			balance_infos: [{ currency: "USD", total_balance: "12.50" }],
		})!;
		expect(balanceLimits(unavailable)[0]!.status).toBe("exhausted");

		const empty = parseBalance({
			is_available: true,
			balance_infos: [{ currency: "USD", total_balance: "0" }],
		})!;
		expect(balanceLimits(empty)[0]!.status).toBe("exhausted");
	});

	test("reports HTTP failures without exposing the key", async () => {
		const result = await fetchBalance("sk-secret-do-not-print", {
			fetch: async () => new Response("nope", { status: 401 }),
		});
		expect(result.balance).toBeNull();
		expect(result.error).toBe("HTTP 401");
		expect(JSON.stringify(result)).not.toContain("sk-secret-do-not-print");
	});
});
