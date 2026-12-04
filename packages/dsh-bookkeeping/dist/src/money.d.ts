/** Amount parsing and formatting. Amounts are stored as integer minor units (cents). */
/** Display symbol per currency, used by formatCents. */
export declare const CURRENCY_SYMBOLS: Readonly<Record<string, string>>;
/** Default cap on a single amount, in units (1e12). */
export declare const DEFAULT_MAX_UNITS = 1000000000000;
export interface ParsedAmount {
    /** Normalized decimal units, e.g. "35.5". */
    units: string;
    /** Amount as integer minor units, e.g. 3550 for 35.50 CNY. */
    cents: number;
    /** Resolved currency code. */
    currency: string;
}
export declare function currencyExponent(currency: string): number;
/** Normalize and validate a currency code: uppercase ISO-4217-ish, exactly 3 letters. */
export declare function normalizeCurrency(currency: string | undefined): string | undefined;
/**
 * Parse an amount from user/model text. String-based parsing avoids floating
 * point artifacts; the result is exact integer minor units.
 *
 * Accepted shapes: "35", "35.5", "¥35", "35元", "35块", "$35.99", "1,234.56".
 * Rejects: empty input, zero, negatives, non-numeric text, malformed thousands
 * separators, fractional digits beyond the currency's exponent, amounts above
 * `maxUnits`, and symbol/currency conflicts.
 *
 * `currency` is an EXPLICIT currency and must not conflict with a symbol;
 * `defaultCurrency` is only used when the amount carries no symbol.
 */
export declare function parseAmount(text: string, opts?: {
    currency?: string;
    defaultCurrency?: string;
    maxUnits?: number;
}): ParsedAmount;
/** Format minor units as a human-readable amount, e.g. "¥1,234.56". */
export declare function formatCents(cents: number, currency: string): string;
/** Render minor units as a plain decimal string, e.g. "1234.56" (for exports). */
export declare function centsToUnits(cents: number, currency: string): string;
