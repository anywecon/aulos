import Database from 'better-sqlite3';

import type { Db, RunResult, SqlParams, SqlValue } from '@/db/types';

type BindValue = string | number | null | Buffer;

function toBind(params: SqlParams): BindValue[] {
  return params.map((v: SqlValue) => (v instanceof Uint8Array ? Buffer.from(v) : v));
}

/**
 * better-sqlite3 registers its SqliteError constructor with the native addon once per process, so
 * in every Jest test file after the first one SQLite errors come from another realm and are not
 * `instanceof Error` there (Jest's `toThrow` then sees no error). Re-throw them as local Errors.
 */
function sqlite<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof Error) throw error;
    const { message, name, code } = error as { message?: unknown; name?: unknown; code?: unknown };
    const local = new Error(typeof message === 'string' ? message : String(error));
    if (typeof name === 'string') local.name = name;
    throw typeof code === 'string' ? Object.assign(local, { code }) : local;
  }
}

export interface NodeDb extends Db {
  close(): void;
}

/**
 * better-sqlite3 implementation of Db, used only by Jest. Same pragmas as the device, and the
 * device's single writer: transactions and root-db writes run one at a time, and a transaction's
 * queries go through its own handle. A root-db write (or transaction) inside a transaction's
 * callback waits for that transaction forever, as on the device, so a test that does it times out.
 */
export function openNodeDb(filename = ':memory:'): NodeDb {
  const conn = new Database(filename);
  conn.pragma('journal_mode = WAL');
  conn.pragma('foreign_keys = ON');
  let tail: Promise<void> = Promise.resolve();

  /** Runs `fn` after every earlier write has finished. */
  async function serial<T>(fn: () => Promise<T>): Promise<T> {
    const previous = tail;
    let release = () => {};
    tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  const exec = async (sql: string): Promise<void> => {
    sqlite(() => conn.exec(sql));
  };
  const run = async (sql: string, params: SqlParams = []): Promise<RunResult> => {
    const r = sqlite(() => conn.prepare(sql).run(...toBind(params)));
    return { changes: r.changes, lastInsertRowId: Number(r.lastInsertRowid) };
  };
  const getAll = async <T>(sql: string, params: SqlParams = []): Promise<T[]> =>
    sqlite(() => conn.prepare<BindValue[], T>(sql).all(...toBind(params)));
  const getFirst = async <T>(sql: string, params: SqlParams = []): Promise<T | null> =>
    sqlite(() => conn.prepare<BindValue[], T>(sql).get(...toBind(params))) ?? null;

  const tx: Db = {
    exec,
    run,
    getAll,
    getFirst,
    transaction: (fn) => fn(tx),
  };

  const db: NodeDb = {
    exec: (sql) => serial(() => exec(sql)),
    run: (sql, params) => serial(() => run(sql, params)),
    getAll,
    getFirst,
    transaction: (fn) =>
      serial(async () => {
        sqlite(() => conn.exec('BEGIN IMMEDIATE'));
        try {
          const result = await fn(tx);
          sqlite(() => conn.exec('COMMIT'));
          return result;
        } catch (error) {
          sqlite(() => conn.exec('ROLLBACK'));
          throw error;
        }
      }),
    close() {
      conn.close();
    },
  };
  return db;
}
