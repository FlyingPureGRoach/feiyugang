/** Data directory resolution. */
/** Env var that overrides the data directory. */
export declare const ENV_DATA_DIR = "DSH_BOOKKEEPING_DATA_DIR";
/** File name of the SQLite ledger database. */
export declare const DB_FILE = "ledger.db";
/** Directory for generated exports (relative to the data dir). */
export declare const EXPORTS_DIR = "exports";
/**
 * Resolve the data directory: explicit config wins, then the environment
 * variable, then ~/.dsh-bookkeeping. Creates it if missing, and returns an
 * absolute path.
 */
export declare function resolveDataDir(explicit?: string): string;
