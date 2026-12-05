import { openDb } from './db.js';
import { seedDatabase } from './seed.js';
import { createNotifier } from './notify.js';
import { createApp } from './app.js';

const DB_FILE = process.env.DB_FILE || 'data/maflag.db';
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';

const db = openDb(DB_FILE);
if (seedDatabase(db)) console.log('נוצר מסד נתונים חדש: 7 יחידות, 10 חיילים בכל אחת, ומלאי התחלתי.');

const notifier = createNotifier();
const app = createApp({ db, notifier, secureCookies: process.env.SECURE_COOKIES === '1', publicUrl: process.env.PUBLIC_URL || '',
  trustProxy: process.env.TRUST_PROXY === '1' });

app.listen(PORT, HOST, () => {
  console.log(`מערכת המחסן פועלת: http://${HOST}:${PORT}`);
  console.log(notifier.channel === 'sms'
    ? 'הודעות נשלחות כ-SMS דרך Twilio.'
    : 'הודעות במצב הדמיה (אין הגדרות Twilio) – נשמרות ביומן וניתן לשלוח דרך קישור וואטסאפ.');
});
