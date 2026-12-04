// יוצר מסד נתונים חדש עם נתוני דוגמה. שימוש: npm run seed -- --force
import fs from 'node:fs';
import { openDb } from './db.js';
import { seedDatabase } from './seed.js';

const DB_FILE = process.env.DB_FILE || 'data/maflag.db';
if (process.argv.includes('--force')) {
  for (const f of [DB_FILE, DB_FILE + '-wal', DB_FILE + '-shm']) fs.rmSync(f, { force: true });
}
const db = openDb(DB_FILE);
console.log(seedDatabase(db) ? `נתוני דוגמה נוצרו ב-${DB_FILE}` : 'מסד הנתונים כבר מכיל נתונים. הוסף --force כדי לאפס.');
