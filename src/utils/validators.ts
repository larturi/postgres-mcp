// Validar que una query sea de solo lectura
export function isReadOnlyQuery(query: string): boolean {
    const normalizedQuery = query.trim().toLowerCase();
    const writeOperations = [
        "insert",
        "update",
        "delete",
        "drop",
        "create",
        "alter",
        "truncate",
        "grant",
        "revoke",
    ];

    return !writeOperations.some((op) =>
        normalizedQuery.startsWith(op) || normalizedQuery.includes(`; ${op}`)
    );
}
