import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

/**
 * Lightweight Cloudflare D1-compatible adapter backed by Node's built-in node:sqlite.
 * Runs the real migrations/0001_init.sql schema with zero drift or npm dependencies.
 */
export function createSqliteD1Adapter(dbPath = ':memory:', migrationPath = null) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');

  if (migrationPath) {
    const sql = readFileSync(migrationPath, 'utf8');
    db.exec(sql);
  }

  function makeStatement(sql, params = []) {
    return {
      bind(...nextParams) {
        return makeStatement(sql, nextParams);
      },
      async all() {
        const stmt = db.prepare(sql);
        const results = stmt.all(...params);
        return { results, success: true };
      },
      async first(colName) {
        const stmt = db.prepare(sql);
        const row = stmt.get(...params);
        if (!row) return null;
        return colName !== undefined ? row[colName] : row;
      },
      async run() {
        const stmt = db.prepare(sql);
        const info = stmt.run(...params);
        return {
          success: true,
          meta: {
            changes: info.changes,
            last_row_id: Number(info.lastInsertRowid),
          },
        };
      },
    };
  }

  return {
    prepare(sql) {
      return makeStatement(sql);
    },
    async exec(sql) {
      db.exec(sql);
      return { count: 1 };
    },
    close() {
      db.close();
    },
  };
}
