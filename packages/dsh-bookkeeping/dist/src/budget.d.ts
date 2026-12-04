/** Monthly budget checks and warnings. */
import type { BookkeepingStore } from './store.js';
import type { EntryType } from './types.js';
/** Ratio at which a budget starts warning (>= 80%). */
export declare const NEAR_RATIO = 0.8;
export type BudgetLevel = 'ok' | 'near' | 'over';
export interface BudgetStatus {
    month: string;
    /** '*' for the overall budget, otherwise the category name. */
    category: string;
    limitCents: number;
    /** Expenses in the month (plus `extraCents` when applicable). */
    spentCents: number;
    usedRatio: number;
    level: BudgetLevel;
}
/**
 * Evaluate every budget that applies to (month, category). Requesting the
 * overall scope ('*') reports ALL budgets of the month (overall plus every
 * category); any other category reports the overall budget plus that
 * category's budget. `extraCents` is the amount of the entry being recorded;
 * it only counts for expense entries.
 */
export declare function checkBudgets(store: BookkeepingStore, month: string, category: string, extraCents?: number, type?: EntryType): BudgetStatus[];
/**
 * Human-readable warning lines for statuses that are near or over budget.
 * `currency` is used for display only; budgets sum recorded minor units.
 */
export declare function budgetMessages(statuses: readonly BudgetStatus[], currency?: string): string[];
