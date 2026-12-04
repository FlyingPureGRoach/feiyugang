/**
 * dsh-bookkeeping — conversational bookkeeping plugin for DeepSeek Harness.
 *
 * Records expenses/income from chat, answers ledger queries, runs reports,
 * exports CSV/HTML, and tracks monthly budgets.
 *
 * Bundle entry: exports the plugin contract (name / inject / Config / apply).
 */
import z from '@deepseek-ai/schemastery';
import { Ledger } from './ledger.js';
import { DEFAULT_MAX_UNITS, normalizeCurrency } from './money.js';
import { resolveDataDir } from './paths.js';
import { BookkeepingStore } from './store.js';
import { registerTools } from './tools.js';
export const name = 'bookkeeping';
export const inject = ['tools'];
/** Runtime configuration schema (Schemastery). */
export const Config = z.object({
    dataDir: z.string(),
    currency: z.string().default('CNY'),
    maxAmount: z.number().default(DEFAULT_MAX_UNITS),
});
export function apply(ctx, config = {}) {
    const dataDir = resolveDataDir(config.dataDir);
    const store = new BookkeepingStore(dataDir);
    ctx.effect(() => () => {
        try {
            store.close();
        }
        catch {
            // The store may already be closed by an earlier teardown.
        }
    });
    const ledger = new Ledger({
        store,
        defaultCurrency: config.currency,
        maxUnits: config.maxAmount,
    });
    registerTools(ctx, {
        ledger,
        dataDir,
        defaultCurrency: normalizeCurrency(config.currency) ?? 'CNY',
    });
}
//# sourceMappingURL=index.js.map