/**
 * dsh-bookkeeping — conversational bookkeeping plugin for DeepSeek Harness.
 *
 * Records expenses/income from chat, answers ledger queries, runs reports,
 * exports CSV/HTML, and tracks monthly budgets.
 *
 * Bundle entry: exports the plugin contract (name / inject / Config / apply).
 */
import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
export declare const name = "bookkeeping";
export declare const inject: string[];
/** Plugin configuration. Defaults are applied by the Cordis schema. */
export interface Config {
    /** Data directory for the SQLite database and exports. Defaults to ~/.dsh-bookkeeping (or $DSH_BOOKKEEPING_DATA_DIR). */
    dataDir?: string;
    /** Default currency for amounts without a symbol. */
    currency?: string;
    /** Maximum accepted amount in units (default 1,000,000,000,000). */
    maxAmount?: number;
}
/** Runtime configuration schema (Schemastery). */
export declare const Config: z<Config>;
export declare function apply(ctx: Context, config?: Config): void;
