/** Natural-language date parsing and date helpers. */
/** Render a Date as a zero-padded local YYYY-MM-DD string. */
export declare function formatDate(d: Date): string;
/**
 * Parse natural-language date text into YYYY-MM-DD, or null when unparseable.
 *
 * Supported (relative to `now`):
 * - Absolute: 2026-08-17, 2026/8/17, 2026.8.17, 2026年8月17日, 8/17, 8月17日, 3月
 * - Day words: 今天/今日/today, 昨天/昨日/yesterday, 前天, 明天, 后天
 * - Weekdays: 周X / 星期X / 礼拜X (this Monday-based week), 上周X, 下周X, 上周/下周
 * - Offsets: N天前/后, N周前/后, N个月前/后, N月前/后
 * - Months: 上个月 / 本月 / 这个月 / 下个月 (day clamped to month length)
 */
export declare function parseDate(text: string, now?: Date): string | null;
/** Extract YYYY-MM from a YYYY-MM-DD date. */
export declare function toMonth(date: string): string;
/**
 * Whether a string is a valid "YYYY-MM-DD" or "YYYY-MM" bound (calendar-checked,
 * within the supported year range).
 */
export declare function isValidDate(s: string): boolean;
/** Current month as YYYY-MM. */
export declare function currentMonth(now?: Date): string;
/** Inclusive first/last day of a YYYY-MM month. */
export declare function monthRange(month: string): {
    start: string;
    end: string;
};
/** Add a month offset to a YYYY-MM string, crossing year boundaries. */
export declare function addMonths(month: string, delta: number): string;
/**
 * Expand a filter bound: "YYYY-MM" becomes the month's first/last day,
 * anything else passes through unchanged (callers validate first).
 */
export declare function normalizeBound(bound: string, mode: 'start' | 'end'): string;
