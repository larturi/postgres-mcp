#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import pg from "pg";
import * as dotenv from "dotenv";
import z from "zod";

dotenv.config();

const { Pool } = pg;

// Configuración de la conexión PostgreSQL
const pool = new Pool({
    host: process.env.PGHOST || "localhost",
    port: parseInt(process.env.PGPORT || "5432"),
    database: process.env.PGDATABASE || "",
    user: process.env.PGUSER,
    password: process.env.PGPASSWORD,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 2000,
    ssl: process.env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: false },
});

const DEFAULT_SCHEMA = process.env.PGSCHEMA || "public";

// Validar que una query sea de solo lectura
function isReadOnlyQuery(query: string): boolean {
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

// Crear el servidor MCP
const server = new McpServer(
    {
        name: "postgres-julia-mcp",
        version: "1.0.0",
    },
    {
        capabilities: {
            tools: {},
        },
    }
);

// Registrar herramienta: list_tables
server.registerTool(
    "list_tables",
    {
        description: "Lista todas las tablas disponibles en la base de datos PostgreSQL 'julia'",
        inputSchema: {
            schema: z.string().optional().describe("Nombre del schema (por defecto: 'public')"),
        },
    },
    async (args) => {
        const schema = args.schema || DEFAULT_SCHEMA;
        const result = await pool.query(
            `SELECT 
                table_name,
                table_type
              FROM information_schema.tables
              WHERE table_schema = $1
              ORDER BY table_name`,
            [schema]
        );

        return {
            content: [
                {
                    type: "text",
                    text: JSON.stringify(result.rows, null, 2),
                },
            ],
        };
    }
);

// Registrar herramienta: describe_table
server.registerTool(
    "describe_table",
    {
        description: "Muestra la estructura completa de una tabla: columnas, tipos de datos, constraints, índices",
        inputSchema: {
            table_name: z.string().describe("Nombre de la tabla a describir"),
            schema: z.string().optional().describe("Nombre del schema (por defecto: 'public')"),
        },
    },
    async (args) => {
        const tableName = args.table_name;
        const schema = args.schema || DEFAULT_SCHEMA;

        // Obtener columnas y tipos
        const columnsResult = await pool.query(
            `SELECT 
                column_name,
                data_type,
                character_maximum_length,
                is_nullable,
                column_default
              FROM information_schema.columns
              WHERE table_schema = $1 AND table_name = $2
              ORDER BY ordinal_position`,
            [schema, tableName]
        );

        // Obtener constraints
        const constraintsResult = await pool.query(
            `SELECT
                tc.constraint_name,
                tc.constraint_type,
                kcu.column_name
              FROM information_schema.table_constraints tc
              LEFT JOIN information_schema.key_column_usage kcu
                ON tc.constraint_name = kcu.constraint_name
                AND tc.table_schema = kcu.table_schema
              WHERE tc.table_schema = $1 AND tc.table_name = $2`,
            [schema, tableName]
        );

        // Obtener índices
        const indexesResult = await pool.query(
            `SELECT
                indexname,
                indexdef
              FROM pg_indexes
              WHERE schemaname = $1 AND tablename = $2`,
            [schema, tableName]
        );

        const description = {
            table: `${schema}.${tableName}`,
            columns: columnsResult.rows,
            constraints: constraintsResult.rows,
            indexes: indexesResult.rows,
        };

        return {
            content: [
                {
                    type: "text",
                    text: JSON.stringify(description, null, 2),
                },
            ],
        };
    }
);

// Registrar herramienta: query
server.registerTool(
    "query",
    {
        description: "Ejecuta una consulta SELECT de solo lectura en la base de datos PostgreSQL 'julia'. No permite operaciones de escritura.",
        inputSchema: {
            sql: z.string().describe("Consulta SQL SELECT a ejecutar (solo lectura)"),
            limit: z.number().optional().default(100).describe("Límite de filas a retornar (por defecto: 100)"),
        },
    },
    async (args) => {
        const sql = args.sql;
        const limit = args.limit || 100;

        // Validar que sea una query de solo lectura
        if (!isReadOnlyQuery(sql)) {
            throw new Error(
                "Solo se permiten consultas SELECT. No se permiten operaciones de escritura."
            );
        }

        // Agregar LIMIT si no existe
        let finalQuery = sql.trim();
        if (!finalQuery.toLowerCase().includes("limit")) {
            finalQuery += ` LIMIT ${limit}`;
        }

        const result = await pool.query(finalQuery);

        return {
            content: [
                {
                    type: "text",
                    text: JSON.stringify(
                        {
                            rowCount: result.rowCount,
                            rows: result.rows,
                        },
                        null,
                        2
                    ),
                },
            ],
        };
    }
);

// Registrar herramienta: table_stats
server.registerTool(
    "table_stats",
    {
        description: "Obtiene estadísticas de una tabla: número de filas, tamaño en disco, última actualización",
        inputSchema: {
            table_name: z.string().describe("Nombre de la tabla"),
            schema: z.string().optional().describe("Nombre del schema (por defecto: 'public')"),
        },
    },
    async (args) => {
        const tableName = args.table_name;
        const schema = args.schema || DEFAULT_SCHEMA;

        const result = await pool.query(
            `SELECT
                schemaname,
                tablename,
                pg_size_pretty(pg_total_relation_size(schemaname||'.'||tablename)) AS size,
                n_live_tup AS row_count,
                last_vacuum,
                last_autovacuum,
                last_analyze,
                last_autoanalyze
              FROM pg_stat_user_tables
              WHERE schemaname = $1 AND tablename = $2`,
            [schema, tableName]
        );

        if (result.rows.length === 0) {
            throw new Error(`Tabla ${schema}.${tableName} no encontrada`);
        }

        return {
            content: [
                {
                    type: "text",
                    text: JSON.stringify(result.rows[0], null, 2),
                },
            ],
        };
    }
);

// Iniciar el servidor
async function main() {
    try {
        // Probar conexión
        await pool.query("SELECT 1");
        console.error("Conexión a PostgreSQL establecida correctamente");

        const transport = new StdioServerTransport();
        await server.connect(transport);
        console.error("Servidor MCP postgres-julia iniciado");
    } catch (error) {
        console.error("Error al iniciar el servidor:", error);
        process.exit(1);
    }
}

// Manejar cierre graceful
process.on("SIGINT", async () => {
    console.error("Cerrando servidor...");
    await pool.end();
    process.exit(0);
});

main();
