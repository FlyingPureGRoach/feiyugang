#!/usr/bin/env node
/** Standalone CLI for the bookkeeping ledger (independent of dsh). */
declare const VERSION: string;
export interface CliIo {
    out: (text: string) => void;
    err: (text: string) => void;
    /** Override the data directory (default: ~/.dsh-bookkeeping or DSH_BOOKKEEPING_DATA_DIR). */
    dataDir?: string;
    /** Clock for relative dates (defaults to real time). */
    now?: () => Date;
    /** Default currency (default CNY). */
    defaultCurrency?: string;
}
/** Run the CLI. Returns the process exit code (0 ok, 1 domain error, 2 usage error). */
export declare function runCli(argv: string[], io: CliIo): number;
export { VERSION };
