import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

/**
 * D1-shaped prepare/bind/run/all/first/batch on node:sqlite.
 * `migrationSql` is executed before any test query, usually migrations/0001_initial.sql.
 */
export function openTestD1(migrationSql) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(migrationSql);

  function wrap(sql, params) {
    return {
      _sql: sql,
      _params: params,
      bind(...args) {
        return wrap(sql, args);
      },
      async run() {
        const info = sqlite.prepare(sql).run(...params);
        return {
          success: true,
          results: [],
          meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid) },
        };
      },
      async first(column) {
        const row = sqlite.prepare(sql).get(...params);
        if (row == null) return null;
        if (column != null) return row[column] ?? null;
        return row;
      },
      async all() {
        const results = sqlite.prepare(sql).all(...params);
        return { success: true, results, meta: {} };
      },
    };
  }

  function execute(sql, params) {
    const isRead = /^\s*(select|with|pragma)\b/i.test(sql) || /\breturning\b/i.test(sql);
    if (isRead) {
      const results = sqlite.prepare(sql).all(...params);
      return { success: true, results, meta: {} };
    }
    const info = sqlite.prepare(sql).run(...params);
    return {
      success: true,
      results: [],
      meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid) },
    };
  }

  const d1 = {
    prepare(sql) {
      return wrap(sql, []);
    },
    async batch(statements) {
      sqlite.exec("BEGIN IMMEDIATE");
      const out = [];
      try {
        for (const statement of statements) {
          out.push(execute(statement._sql, statement._params || []));
        }
        sqlite.exec("COMMIT");
        return out;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
    exec(sql) {
      sqlite.exec(sql);
    },
  };
  return { d1, sqlite };
}

export function openTestD1FromFile(file) {
  return openTestD1(readFileSync(file, "utf8"));
}
