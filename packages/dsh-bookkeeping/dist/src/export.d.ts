/** CSV and HTML export. */
import { type BookkeepingStore } from './store.js';
import type { Entry, EntryFilter } from './types.js';
/** Render entries as UTF-8 (BOM-prefixed for spreadsheet compatibility) RFC 4180-style CSV. */
export declare function toCsv(entries: readonly Entry[]): string;
export interface HtmlMeta {
    title?: string;
    range?: string;
    expenseCents?: number;
    incomeCents?: number;
    /** Currency used for the summary cards (default CNY). */
    currency?: string;
}
/** Render entries as a self-contained HTML report (inline CSS, no JS). */
export declare function toHtml(entries: readonly Entry[], meta?: HtmlMeta): string;
export interface ExportResult {
    path: string;
    count: number;
    format: 'csv' | 'html';
}
export interface ExportOptions {
    /** Currency for the HTML summary cards (default CNY). */
    currency?: string;
    title?: string;
}
/** Write entries matching `filter` to a timestamped file under `outDir`.
 *  Exports the full matching set (up to EXPORT_LIST_LIMIT_MAX rows). */
export declare function exportEntries(store: BookkeepingStore, filter: EntryFilter, format: 'csv' | 'html', outDir: string, options?: ExportOptions): ExportResult;
