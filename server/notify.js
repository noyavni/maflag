import { toE164 } from './validate.js';

/**
 * שליחת הודעות לחיילים.
 *
 * אם מוגדרים משתני הסביבה של Twilio, ההודעה נשלחת כ-SMS אמיתי:
 *   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM  (מספר שולח או Messaging Service SID)
 * אחרת ההודעה נשמרת ביומן ההודעות במצב "simulated", והממשק מציג קישור וואטסאפ
 * שבו אפשר לשלוח את אותה הודעה ידנית בלחיצה אחת.
 */
export function createNotifier(env = process.env, fetchImpl = globalThis.fetch) {
  const sid = env.TWILIO_ACCOUNT_SID;
  const token = env.TWILIO_AUTH_TOKEN;
  const from = env.TWILIO_FROM;

  if (sid && token && from) {
    return {
      channel: 'sms',
      async send(phone, body) {
        const params = new URLSearchParams({ To: toE164(phone), Body: body });
        if (from.startsWith('MG')) params.set('MessagingServiceSid', from);
        else params.set('From', from);
        const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
          method: 'POST',
          headers: {
            Authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'),
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: params,
        });
        if (!res.ok) {
          const text = await res.text();
          return { status: 'failed', error: `Twilio ${res.status}: ${text.slice(0, 300)}` };
        }
        return { status: 'sent' };
      },
    };
  }

  return {
    channel: 'simulated',
    async send() {
      return { status: 'simulated' };
    },
  };
}

export function whatsappLink(phone, body) {
  return `https://wa.me/${toE164(phone).slice(1)}?text=${encodeURIComponent(body)}`;
}
