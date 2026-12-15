import fs from "node:fs";
import path from "node:path";
import initSqlJs, { type Database, type SqlJsStatic } from "sql.js";
import {
  GuitarHomeRepository,
  runMigrations,
  type MigrationRunResult,
  type SqlDatabaseAdapter,
  type SqlParam,
} from "@/core";

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

function getSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    const wasmPath = path.join(
      process.cwd(),
      "node_modules",
      "sql.js",
      "dist",
      "sql-wasm.wasm",
    );
    sqlJsPromise = initSqlJs({
      locateFile: () => wasmPath,
    });
  }
  return sqlJsPromise;
}

export interface SqliteAdapterOptions {
  /** Path to persistent .sqlite file. Omit for an in-memory database. */
  filePath?: string;
}

export class SqlJsDatabaseAdapter implements SqlDatabaseAdapter {
  private inTransaction = false;

  public constructor(
    private readonly db: Database,
    private readonly filePath?: string,
  ) {
    this.db.exec("PRAGMA foreign_keys = ON;");
  }

  public exec(sql: string): void {
    this.db.exec(sql);
    if (!this.inTransaction) {
      this.flush();
    }
  }

  public run(sql: string, params: readonly SqlParam[] = []): void {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params as (string | number | null | Uint8Array)[]);
      stmt.step();
    } finally {
      stmt.free();
    }
    if (!this.inTransaction) {
      this.flush();
    }
  }

  public query<T extends Record<string, unknown>>(
    sql: string,
    params: readonly SqlParam[] = [],
  ): T[] {
    const stmt = this.db.prepare(sql);
    const rows: T[] = [];
    try {
      stmt.bind(params as (string | number | null | Uint8Array)[]);
      while (stmt.step()) {
        rows.push(stmt.getAsObject() as T);
      }
    } finally {
      stmt.free();
    }
    return rows;
  }

  public get<T extends Record<string, unknown>>(
    sql: string,
    params: readonly SqlParam[] = [],
  ): T | null {
    const rows = this.query<T>(sql, params);
    return rows[0] ?? null;
  }

  public transaction<T>(fn: () => T): T {
    if (this.inTransaction) {
      return fn();
    }
    this.inTransaction = true;
    this.db.exec("BEGIN TRANSACTION;");
    try {
      const result = fn();
      this.db.exec("COMMIT;");
      this.inTransaction = false;
      this.flush();
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK;");
      this.inTransaction = false;
      throw error;
    }
  }

  public flush(): void {
    if (!this.filePath) return;
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const binary = this.db.export();
    fs.writeFileSync(this.filePath, Buffer.from(binary));
  }

  public close(): void {
    this.flush();
    this.db.close();
  }
}

export async function createSqliteAdapter(
  options: SqliteAdapterOptions = {},
): Promise<SqlJsDatabaseAdapter> {
  const SQL = await getSqlJs();
  let initialBytes: Uint8Array | undefined;
  if (options.filePath && fs.existsSync(options.filePath)) {
    initialBytes = new Uint8Array(fs.readFileSync(options.filePath));
  }
  const db = initialBytes ? new SQL.Database(initialBytes) : new SQL.Database();
  return new SqlJsDatabaseAdapter(db, options.filePath);
}

export interface ServerStorageContext {
  adapter: SqlJsDatabaseAdapter;
  repository: GuitarHomeRepository;
  migrations: MigrationRunResult;
  dbPath: string;
}

let serverStoragePromise: Promise<ServerStorageContext> | null = null;

export function getDataDirectory(): string {
  const configured = process.env.GUITAR_HOME_DATA_DIR?.trim();
  if (configured) {
    return path.resolve(process.cwd(), configured);
  }
  return path.resolve(process.cwd(), "data");
}

export async function getServerStorage(): Promise<ServerStorageContext> {
  if (!serverStoragePromise) {
    serverStoragePromise = (async () => {
      const dbPath = path.join(getDataDirectory(), "guitar-home.sqlite");
      const adapter = await createSqliteAdapter({ filePath: dbPath });
      const migrations = runMigrations(adapter);
      const repository = new GuitarHomeRepository(adapter);
      return { adapter, repository, migrations, dbPath };
    })();
  }
  return serverStoragePromise;
}
