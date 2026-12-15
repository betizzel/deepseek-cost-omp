import { describe, expect, test } from "bun:test";
import { formatDuration, isCnHoliday, isPeak, nextTransition, statusText } from "../src/schedule.ts";

const at = (iso: string) => Date.parse(iso);

describe("DeepSeek peak schedule", () => {
	test("weekday windows are 01:00-04:00 and 06:00-10:00 UTC", () => {
		expect(isPeak(at("2026-12-10T00:59:00Z"))).toBe(false);
		expect(isPeak(at("2026-12-10T01:00:00Z"))).toBe(true);
		expect(isPeak(at("2026-12-10T03:59:00Z"))).toBe(true);
		expect(isPeak(at("2026-12-10T04:00:00Z"))).toBe(false);
		expect(isPeak(at("2026-12-10T05:59:00Z"))).toBe(false);
		expect(isPeak(at("2026-12-10T06:00:00Z"))).toBe(true);
		expect(isPeak(at("2026-12-10T09:59:00Z"))).toBe(true);
		expect(isPeak(at("2026-12-10T10:00:00Z"))).toBe(false);
	});

	test("weekends are off-peak", () => {
		expect(isPeak(at("2026-12-12T02:00:00Z"))).toBe(false);
		expect(isPeak(at("2026-12-13T07:00:00Z"))).toBe(false);
	});

	test("Chinese public holidays are off-peak on weekdays", () => {
		expect(isCnHoliday(at("2026-10-01T02:00:00Z"))).toBe(true);
		expect(isPeak(at("2026-10-01T02:00:00Z"))).toBe(false);
		expect(isPeak(at("2027-02-08T02:00:00Z"))).toBe(false);
		expect(isPeak(at("2027-02-15T02:00:00Z"))).toBe(true);
	});

	test("holiday dates use the Beijing calendar day", () => {
		expect(isCnHoliday(at("2026-09-30T16:00:00Z"))).toBe(true); // Beijing Oct 1
		expect(isCnHoliday(at("2026-10-07T16:00:00Z"))).toBe(false); // Beijing Oct 8
		expect(isPeak(at("2026-09-30T16:00:00Z"))).toBe(false);
		expect(isPeak(at("2026-10-07T16:00:00Z"))).toBe(false);
	});

	test("next transition crosses nights, weekends, and holidays", () => {
		expect(new Date(nextTransition(at("2026-12-10T06:04:00Z")).at).toISOString()).toBe("2026-12-10T10:00:00.000Z");
		expect(nextTransition(at("2026-12-10T06:04:00Z")).toPeak).toBe(false);
		expect(new Date(nextTransition(at("2026-12-10T06:04:30Z")).at).toISOString()).toBe("2026-12-10T10:00:00.000Z");
		expect(new Date(nextTransition(at("2026-12-10T00:59:59Z")).at).toISOString()).toBe("2026-12-10T01:00:00.000Z");
		expect(new Date(nextTransition(at("2026-12-10T10:00:00Z")).at).toISOString()).toBe("2026-12-11T01:00:00.000Z");
		expect(nextTransition(at("2026-12-10T10:00:00Z")).toPeak).toBe(true);
		expect(new Date(nextTransition(at("2026-12-11T23:00:00Z")).at).toISOString()).toBe("2026-12-14T01:00:00.000Z");
		expect(new Date(nextTransition(at("2026-09-30T12:00:00Z")).at).toISOString()).toBe("2026-10-08T01:00:00.000Z");
	});

	test("status and duration text", () => {
		expect(formatDuration(3 * 3_600_000 + 56 * 60_000)).toBe("3h 56m");
		expect(formatDuration(4 * 60_000)).toBe("4m");
		expect(statusText(at("2026-12-10T06:04:00Z"))).toBe("DS PEAK · 3h 56m left");
		expect(statusText(at("2026-12-10T10:00:00Z"))).toBe("DS OFF · peak in 15h");
	});
});
