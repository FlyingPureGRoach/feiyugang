/** Built-in categories and keyword auto-categorization. */
export type CategoryKind = 'expense' | 'income' | 'both';
export interface CategoryInfo {
    name: string;
    kind: CategoryKind;
    keywords: readonly string[];
}
export declare const DEFAULT_CATEGORY = "\u5176\u4ED6";
/**
 * Built-in categories. Order matters: when two keywords of the same length
 * match, the earlier category wins.
 */
export declare const BUILTIN_CATEGORIES: readonly CategoryInfo[];
/** A custom keyword → category rule (from the database). */
export interface RuleLike {
    keyword: string;
    category: string;
}
export interface CategorizeResult {
    category: string;
    matched: boolean;
    keyword: string | null;
}
/**
 * Auto-categorize free text. Custom rules are consulted alongside built-in
 * keywords; the longest matching keyword wins, ties go to custom rules, and
 * the default category is returned when nothing matches. Matching is
 * case-insensitive substring matching.
 */
export declare function categorize(text: string, rules?: readonly RuleLike[]): CategorizeResult;
/** Normalize a category name: trim, strip control characters, enforce limits. */
export declare function normalizeCategory(name: string): string;
/** All known category names: built-ins plus categories used by custom rules. */
export declare function categoryNames(rules: readonly RuleLike[]): string[];
/** Kind of a built-in category (undefined for categories introduced by rules). */
export declare function categoryKind(name: string): CategoryKind | undefined;
/** Whether a name is a built-in category or one introduced by a rule. */
export declare function isKnownCategory(name: string, rules: readonly RuleLike[]): boolean;
