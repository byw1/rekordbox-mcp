/**
 * Thin wrapper over the official SQLite WebAssembly build. Using WASM instead of
 * a native addon means one artifact works on every OS, CPU and Node version
 * (Claude Desktop's bundled runtime, Stream Deck's runtime, CI) with no compiler
 * or prebuilt binaries.
 */
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';

type Sqlite3 = Awaited<ReturnType<typeof sqlite3InitModule>>;
type OoDb = InstanceType<Sqlite3['oo1']['DB']>;

export type Row = Record<string, unknown>;
export type BindValue = string | number | bigint | null | Uint8Array | boolean;

let sqlitePromise: Promise<Sqlite3> | undefined;

function getSqlite(): Promise<Sqlite3> {
  if (!sqlitePromise) {
    // Silence the module's own stdout prints: stdout is the MCP channel.
    sqlitePromise = (sqlite3InitModule as unknown as (opts?: object) => Promise<Sqlite3>)({
      print: () => {},
      printErr: () => {},
    });
  }
  return sqlitePromise;
}

export class QueryTimeoutError extends Error {
  constructor() {
    super('Query took too long and was stopped.');
    this.name = 'QueryTimeoutError';
  }
}

/** An in-memory SQLite database (read-only unless opened with `writable`). */
export class MemoryDatabase {
  private constructor(
    private readonly sqlite3: Sqlite3,
    private readonly db: OoDb,
  ) {}

  static async fromBytes(bytes: Uint8Array, opts: { writable?: boolean } = {}): Promise<MemoryDatabase> {
    const sqlite3 = await getSqlite();
    const db = new sqlite3.oo1.DB(':memory:', opts.writable ? 'c' : 'r');
    const ptr = sqlite3.wasm.allocFromTypedArray(bytes);
    const { capi } = sqlite3;
    const rc = capi.sqlite3_deserialize(
      db.pointer!,
      'main',
      ptr,
      bytes.byteLength,
      bytes.byteLength,
      capi.SQLITE_DESERIALIZE_FREEONCLOSE | (opts.writable ? capi.SQLITE_DESERIALIZE_RESIZEABLE : capi.SQLITE_DESERIALIZE_READONLY),
    );
    if (rc !== 0) {
      db.close();
      throw new Error(`Could not open the library snapshot (sqlite rc=${rc}).`);
    }
    if (!opts.writable) db.exec('PRAGMA query_only = 1');
    return new MemoryDatabase(sqlite3, db);
  }

  /** Runs one statement that changes data; returns the number of rows changed. */
  run(sql: string, params: BindValue[] = []): number {
    this.db.exec({ sql, bind: (params.length ? params : undefined) as never });
    return this.db.changes() as number;
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  /** The current database image. */
  export(): Uint8Array {
    return this.sqlite3.capi.sqlite3_js_db_export(this.db.pointer!) as Uint8Array;
  }

  all<T = Row>(sql: string, params: BindValue[] = []): T[] {
    return this.db.selectObjects(sql, (params.length ? params : undefined) as never) as T[];
  }

  get<T = Row>(sql: string, params: BindValue[] = []): T | undefined {
    return (this.db.selectObject(sql, (params.length ? params : undefined) as never) as T | undefined) ?? undefined;
  }

  tables(): string[] {
    return this.db.selectValues("SELECT name FROM sqlite_master WHERE type IN ('table','view') ORDER BY name") as string[];
  }

  columns(table: string): string[] {
    return this.db.selectValues('SELECT name FROM pragma_table_info(?)', [table]) as string[];
  }

  /**
   * Runs one read-only statement with a row cap and a wall-clock budget.
   * Returns column names and rows.
   */
  readOnlyQuery(
    sql: string,
    params: BindValue[] = [],
    opts: { maxRows?: number; timeoutMs?: number } = {},
  ): { columns: string[]; rows: unknown[][]; truncated: boolean } {
    const maxRows = opts.maxRows ?? 500;
    const deadline = Date.now() + (opts.timeoutMs ?? 3000);
    const stmt = this.db.prepare(sql);
    try {
      if (!this.sqlite3.capi.sqlite3_stmt_readonly(stmt.pointer!)) {
        throw new Error('Only read-only SELECT queries are allowed.');
      }
      if (params.length) stmt.bind(params as never);
      const columns = stmt.getColumnNames() as string[];
      const rows: unknown[][] = [];
      let truncated = false;
      let steps = 0;
      // Abort long-running queries (e.g. accidental cross joins).
      this.sqlite3.capi.sqlite3_progress_handler(this.db.pointer!, 10_000, () => (Date.now() > deadline ? 1 : 0), 0);
      while (stmt.step()) {
        if (rows.length >= maxRows) {
          truncated = true;
          break;
        }
        rows.push(stmt.get([]) as unknown[]);
        if (++steps % 256 === 0 && Date.now() > deadline) throw new QueryTimeoutError();
      }
      return { columns, rows, truncated };
    } catch (e) {
      if (Date.now() > deadline) throw new QueryTimeoutError();
      throw e;
    } finally {
      this.sqlite3.capi.sqlite3_progress_handler(this.db.pointer!, 0, 0 as never, 0);
      stmt.finalize();
    }
  }

  close(): void {
    this.db.close();
  }
}
