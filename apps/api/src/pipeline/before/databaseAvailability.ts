// Only classify Supabase transport failures before any upstream dispatch.
// Never retry a request or interpret arbitrary provider error text as a status.
export class DatabaseUnavailable extends Error {
    constructor() {
        super("gateway_database_unavailable");
    }
}

type DatabaseResponse = { status?: number; error: unknown };

export function databaseUnavailable(response: DatabaseResponse): boolean {
    return Boolean(response.error) && [0, 502, 503, 504, 520, 521, 522, 523, 524].includes(response.status ?? -1);
}

export function checkDatabaseResponse(response: DatabaseResponse) {
    if (databaseUnavailable(response)) {
        throw new DatabaseUnavailable();
    }
}
