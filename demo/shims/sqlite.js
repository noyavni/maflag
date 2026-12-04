// תחליף ל-node:sqlite בדפדפן, מעל sql.js (SQLite שקומפל ל-JavaScript).
// ממשק זהה לחלק של DatabaseSync שקוד השרת משתמש בו: exec, prepare().get/all/run.

export class DatabaseSync {
  constructor() {
    const SQL = globalThis.__SQL;
    this.db = globalThis.__DEMO_DB_BYTES ? new SQL.Database(globalThis.__DEMO_DB_BYTES) : new SQL.Database();
    globalThis.__DEMO_DB = this;
  }

  exec(sql) {
    this.db.exec(sql);
  }

  prepare(sql) {
    const db = this.db;
    const norm = (params) => params.map((p) => (p === undefined ? null : typeof p === 'boolean' ? Number(p) : p));
    const withStmt = (params, fn) => {
      const st = db.prepare(sql);
      try {
        if (params.length) st.bind(norm(params));
        return fn(st);
      } finally {
        st.free();
      }
    };
    return {
      get: (...params) => withStmt(params, (st) => (st.step() ? st.getAsObject() : undefined)),
      all: (...params) => withStmt(params, (st) => {
        const rows = [];
        while (st.step()) rows.push(st.getAsObject());
        return rows;
      }),
      run: (...params) => {
        withStmt(params, (st) => { while (st.step()); });
        const changes = db.getRowsModified();
        const id = db.exec('SELECT last_insert_rowid()')[0].values[0][0];
        return { changes, lastInsertRowid: id };
      },
    };
  }

  export() {
    const bytes = this.db.export();
    this.db.exec('PRAGMA foreign_keys = ON'); // export פותח מחדש את מסד הנתונים
    return bytes;
  }
}
