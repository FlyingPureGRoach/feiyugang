/** Shared human-readable text formatting (used by both the tools and the CLI). */
import type { BudgetStatus } from './budget.js';
import type { CategoryInfo } from './categories.js';
import type { CategoryRow, DailyRow, MonthlyRow, PeriodTotals, TrendRow } from './report.js';
import type { BudgetRow, CategoryRule, Entry } from './types.js';
/** One-line entry description, e.g. "#12 2026-08-17 餐饮 -¥35.00 午饭 [外卖]". */
export declare function formatEntryLine(e: Entry, options?: {
    withId?: boolean;
}): string;
/** Entry list with a trailing totals line. */
export declare function formatList(entries: readonly Entry[], totals: PeriodTotals, currency?: string): string;
export declare function formatDaily(rows: readonly DailyRow[], currency?: string): string;
export declare function formatMonthly(rows: readonly MonthlyRow[], currency?: string): string;
export declare function formatCategory(rows: readonly CategoryRow[], currency?: string): string;
export declare function formatTrend(rows: readonly TrendRow[], currency?: string): string;
export declare function formatBudgetStatus(statuses: readonly BudgetStatus[], currency?: string): string;
export declare function formatBudgets(rows: readonly BudgetRow[], currency?: string): string;
export declare function formatCategories(builtin: readonly CategoryInfo[], rules: readonly CategoryRule[]): string;
export declare function formatRules(rules: readonly CategoryRule[]): string;
