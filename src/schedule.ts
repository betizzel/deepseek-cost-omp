/**
 * DeepSeek's peak/off-peak schedule.
 *
 * Source: https://api-docs.deepseek.com/quick_start/pricing
 * Peak is 01:00-04:00 and 06:00-10:00 UTC, Monday through Friday, excluding
 * Chinese public holidays. Everything else is off-peak at 50% of peak.
 *
 * Peak windows are 09:00-12:00 and 14:00-18:00 Beijing time, so each window
 * falls on the same UTC and Beijing calendar date as its UTC date. Chinese
 * holidays are Beijing (UTC+8) calendar dates, so holiday checks evaluate the
 * Beijing date rather than the UTC date.
 */

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** Inclusive Beijing-date ranges from the State Council notices. */
const CN_HOLIDAY_RANGES: ReadonlyArray<readonly [string, string]> = [
	// 2026 (国办发明电〔2025〕7号)
	["2026-01-01", "2026-01-03"],
	["2026-02-15", "2026-02-23"],
	["2026-04-04", "2026-04-06"],
	["2026-05-01", "2026-05-05"],
	["2026-06-19", "2026-06-21"],
	["2026-09-25", "2026-09-27"],
	["2026-10-01", "2026-10-07"],
	// 2027 (国办发明电〔2026〕10号)
	["2027-01-01", "2027-01-03"],
	["2027-02-05", "2027-02-13"],
	["2027-04-03", "2027-04-05"],
	["2027-05-01", "2027-05-05"],
	["2027-06-09", "2027-06-09"],
	["2027-09-15", "2027-09-15"],
	["2027-10-01", "2027-10-07"],
];

/** Peak windows as minutes after 00:00 UTC. */
export const PEAK_WINDOWS_UTC: ReadonlyArray<readonly [number, number]> = [
	[60, 240], // 01:00-04:00
	[360, 600], // 06:00-10:00
];

export const OFF_PEAK_MULTIPLIER = 0.5;

function pad2(value: number): string {
	return value < 10 ? `0${value}` : String(value);
}

/** Stable UTC date key, YYYY-MM-DD. */
export function utcDateKey(ms: number): string {
	const date = new Date(ms);
	return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function expandRanges(ranges: ReadonlyArray<readonly [string, string]>): Set<string> {
	const dates = new Set<string>();
	for (const [start, end] of ranges) {
		const startMs = Date.parse(`${start}T00:00:00Z`);
		const endMs = Date.parse(`${end}T00:00:00Z`);
		if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
		for (let cursor = startMs; cursor <= endMs; cursor += DAY_MS) {
			dates.add(utcDateKey(cursor));
		}
	}
	return dates;
}

const CN_HOLIDAYS = expandRanges(CN_HOLIDAY_RANGES);

export function isCnHoliday(ms: number): boolean {
	// Beijing is UTC+8 year-round; holiday ranges are Beijing calendar dates.
	return CN_HOLIDAYS.has(utcDateKey(ms + 8 * 60 * 60 * 1000));
}

/** True on a weekday inside a peak window, ignoring holidays. */
export function isNominalPeak(ms: number): boolean {
	const date = new Date(ms);
	const weekday = date.getUTCDay();
	if (weekday < 1 || weekday > 5) return false;
	const minutes = date.getUTCHours() * 60 + date.getUTCMinutes();
	return PEAK_WINDOWS_UTC.some(([start, end]) => minutes >= start && minutes < end);
}

/** The price tier DeepSeek actually bills at `ms`. */
export function isPeak(ms: number): boolean {
	return isNominalPeak(ms) && !isCnHoliday(ms);
}

export interface Transition {
	at: number;
	/** The state that begins at `at`. */
	toPeak: boolean;
}

/** UTC minute offsets where `isPeak` can change: window starts and ends. */
const TRANSITION_MINUTES = [60, 240, 360, 600] as const;
const MAX_SCAN_DAYS = 366;

/**
 * First boundary where the pricing tier changes. The tier can only change at
 * 01:00, 04:00, 06:00, or 10:00 UTC, so scan those candidates day by day
 * instead of minute by minute.
 */
export function nextTransition(ms: number): Transition {
	const current = isPeak(ms);
	const firstDay = Math.floor(ms / DAY_MS) * DAY_MS;
	const lastDay = firstDay + MAX_SCAN_DAYS * DAY_MS;
	for (let day = firstDay; day <= lastDay; day += DAY_MS) {
		for (const minute of TRANSITION_MINUTES) {
			const candidate = day + minute * MINUTE_MS;
			if (candidate <= ms) continue;
			const state = isPeak(candidate);
			if (state !== current) return { at: candidate, toPeak: state };
		}
	}
	return { at: lastDay + DAY_MS, toPeak: !current };
}

export interface PeakState {
	peak: boolean;
	holiday: boolean;
	next: Transition;
}

export function peakState(ms: number): PeakState {
	return { peak: isPeak(ms), holiday: isCnHoliday(ms), next: nextTransition(ms) };
}

/** Compact countdown, e.g. "3h 56m", "4m", "2d 3h". */
export function formatDuration(ms: number): string {
	const totalMinutes = Math.max(0, Math.ceil(ms / MINUTE_MS));
	const days = Math.floor(totalMinutes / (24 * 60));
	const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
	const minutes = totalMinutes % 60;
	if (days > 0) return `${days}d ${hours}h`;
	if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
	return `${minutes}m`;
}

/** Footer status segment text. */
export function statusText(ms: number): string {
	const state = peakState(ms);
	const remaining = formatDuration(state.next.at - ms);
	return state.peak ? `DS PEAK · ${remaining} left` : `DS OFF · peak in ${remaining}`;
}
