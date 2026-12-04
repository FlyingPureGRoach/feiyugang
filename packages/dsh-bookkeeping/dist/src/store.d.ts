/** SQLite persistence layer (better-sqlite3, synchronous). */
import Database from 'better-sqlite3';
import type { BudgetRow, CategoryRule, Entry, EntryFilter, EntryType, NewEntry } from './types.js';
/** Cap used by exports (personal ledgers never get close). */
export declare const EXPORT_LIST_LIMIT_MAX = 1000000;
export declare class BookkeepingStore {
    /** Raw database handle, exposed for read-only aggregation queries. */
    readonly db: Database.Database;
    constructor(dataDir: string);
    close(): void;
    addEntry(input: NewEntry): Entry;
    getEntry(id: number): Entry | null;
    listEntries(filter?: EntryFilter, options?: {
        maxLimit?: number;
    }): Entry[];
    removeEntry(id: number): boolean;
    addRule(keyword: string, category: string): CategoryRule;
    removeRule(keyword: string): boolean;
    listRules(): CategoryRule[];
    setBudget(month: string, category: string, limitCents: number): BudgetRow;
    removeBudget(month: string, category: string): boolean;
    getBudget(month: string, category: string): BudgetRow | null;
    listBudgets(month?: string): BudgetRow[];
    /** Sum of entries of a type in a month, optionally restricted to a category. */
    spend(month: string, type: EntryType, category?: string): number;
    /** Expense and income totals for a month. */
    monthTotals(month: string): {
        expenseCents: number;
        incomeCents: number;
    };
}
