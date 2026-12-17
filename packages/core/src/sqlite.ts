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

  /**
   * All rows as objects. Big result sets are fetched as a single JSON string
   * built inside SQLite and parsed once: crossing the WASM boundary per cell is
   * by far the slowest part of reading 20,000+ tracks (5-10x slower).
   * Falls back to row-by-row for results JSON can't hold (BLOBs) or that have
   * duplicate column names.
   */
  all<T = Row>(sql: string, params: BindValue[] = []): T[] {
    const bind = (params.length ? params : undefined) as never;
    const names = this.columnNames(sql);
    if (names && names.length && new Set(names).size === names.length) {
      const cols = names.map((n) => `"${n.replace(/"/g, '""')}"`).join(',');
      try {
        const json = this.db.selectValue(`SELECT json_group_array(json_array(${cols})) FROM (${sql})`, bind) as string | undefined;
        const rows = JSON.parse(json ?? '[]') as unknown[][];
        const out = new Array<T>(rows.length);
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i]!;
          const o: Record<string, unknown> = {};
          for (let c = 0; c < names.length; c++) o[names[c]!] = r[c];
          out[i] = o as T;
        }
        return out;
      } catch {
        // BLOB column or SQL that can't be wrapped: use the generic path.
      }
    }
    return this.db.selectObjects(sql, bind) as T[];
  }

  private nameCache = new Map<string, string[] | null>();

  private columnNames(sql: string): string[] | null {
    let names = this.nameCache.get(sql);
    if (names === undefined) {
      try {
        const stmt = this.db.prepare(sql);
        try {
          names = stmt.getColumnNames() as string[];
        } finally {
          stmt.finalize();
        }
      } catch {
        names = null;
      }
      if (this.nameCache.size > 200) this.nameCache.clear();
      this.nameCache.set(sql, names);
    }
    return names;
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
