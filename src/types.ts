import pg from "pg";

export interface ToolContext {
    pool: pg.Pool;
    defaultSchema: string;
}
