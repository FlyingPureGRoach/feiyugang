/** Shared types for the dsh-bookkeeping plugin. */
/** Validation/domain error with a user-facing message. */
export class LedgerError extends Error {
    constructor(message) {
        super(message);
        this.name = 'LedgerError';
    }
}
//# sourceMappingURL=types.js.map