/** Registration of the model-callable dsh tools. */
import type { Context } from '@deepseek-ai/cordis';
import type { Ledger } from './ledger.js';
export interface ToolDeps {
    ledger: Ledger;
    dataDir: string;
    defaultCurrency: string;
}
export declare function registerTools(ctx: Context, deps: ToolDeps): void;
