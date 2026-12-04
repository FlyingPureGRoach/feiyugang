/** Domain service shared by the dsh tools and the CLI. */
import { type CategoryInfo } from './categories.js';
import { type PeriodTotals, type ReportFilter, type ReportKind, type ReportResult } from './report.js';
import type { BookkeepingStore } from './store.js';
import { type BudgetRow, type CategoryRule, type Entry, type EntryFilter, type EntryInput, type EntryType } from './types.js';
import { type ExportResult } from './export.js';
export interface LedgerDeps {
    store: BookkeepingStore;
    /** Currency used when an amount carries no symbol; default 'CNY'. */
    defaultCurrency?: string;
    /** Maximum accepted amount in units; default 1e12. */
    maxUnits?: number;
    /** Clock used for "today" and relative dates; defaults to real time. */
    now?: () => Date;
}
export interface AddResult {
    entry: Entry;
    /** Whether the category was auto-detected rather than given explicitly. */
    autoCategory: boolean;
    /** Budget warnings raised by this entry (empty when all good). */
    warnings: string[];
}
export interface ListResult {
    entries: Entry[];
    totals: PeriodTotals;
}
export interface SetBudgetResult {
    row: BudgetRow | null;
    /** True when the budget was removed (amount "0"). */
    removed: boolean;
}
export declare class Ledger {
    private readonly store;
    private readonly defaultCurrency;
    private readonly maxUnits;
    private readonly now;
    constructor(deps: LedgerDeps);
    private rules;
    add(input: EntryInput): AddResult;
    list(filter?: EntryFilter): ListResult;
    remove(id: number): boolean;
    categorize(text: string): {
        category: string;
        matched: boolean;
        keyword: string | null;
    };
    categories(): {
        builtin: CategoryInfo[];
        rules: CategoryRule[];
    };
    rulesList(): CategoryRule[];
    addRule(keyword: string, category: string): CategoryRule;
    removeRule(keyword: string): boolean;
    setBudget(input: {
        month?: string;
        category?: string;
        amountText: string;
    }): SetBudgetResult;
    budgets(month?: string): BudgetRow[];
    report(kind: ReportKind, filter?: ReportFilter & {
        months?: number;
    }): ReportResult;
    exportEntries(filter: EntryFilter, format: 'csv' | 'html', outDir: string): ExportResult;
    /** Budget statuses for a month/category (used by the budget tool). */
    budgetStatus(month: string, category: string, extraCents?: number, type?: EntryType): import("./budget.js").BudgetStatus[];
}
