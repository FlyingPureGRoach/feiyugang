/** Aggregation queries: daily / monthly / category summaries and trends. */
import type { BookkeepingStore } from './store.js';
import type { EntryType } from './types.js';
export type TypeFilter = EntryType | 'all';
export interface ReportFilter {
    type?: TypeFilter;
    category?: string;
    /** YYYY-MM-DD or YYYY-MM. */
    start?: string;
    /** YYYY-MM-DD or YYYY-MM. */
    end?: string;
    /** YYYY-MM. */
    month?: string;
}
export interface DailyRow {
    date: string;
    expenseCents: number;
    incomeCents: number;
    count: number;
}
export interface MonthlyRow {
    month: string;
    expenseCents: number;
    incomeCents: number;
    netCents: number;
    count: number;
}
export interface CategoryRow {
    category: string;
    amountCents: number;
    count: number;
    /** Share (0..1] of the total amount in the filtered result. */
    share: number;
}
export interface TrendRow {
    month: string;
    expenseCents: number;
    incomeCents: number;
}
export type ReportKind = 'daily' | 'monthly' | 'category' | 'trend';
export type ReportRows = DailyRow[] | MonthlyRow[] | CategoryRow[] | TrendRow[];
export interface ReportResult {
    kind: ReportKind;
    rows: ReportRows;
}
export interface PeriodTotals {
    expenseCents: number;
    incomeCents: number;
    count: number;
}
/** Per-day expense/income totals in ascending date order. */
export declare function dailySummary(store: BookkeepingStore, filter?: ReportFilter): DailyRow[];
/** Per-month expense/income/net totals in ascending month order. */
export declare function monthlySummary(store: BookkeepingStore, filter?: ReportFilter): MonthlyRow[];
/** Per-category totals, sorted by amount descending, with share of the total. */
export declare function categorySummary(store: BookkeepingStore, filter?: ReportFilter): CategoryRow[];
/** Monthly totals for the last `months` months ending at `now`, zero-filled. */
export declare function trend(store: BookkeepingStore, months: number, filter?: ReportFilter, now?: Date): TrendRow[];
/** Total expense/income/count over a filter. */
export declare function periodTotals(store: BookkeepingStore, filter?: ReportFilter): PeriodTotals;
