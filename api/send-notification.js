
/**
 * Vercel Serverless: POST /api/send-notification
 * Body: { tokens: string[], title: string, body: string, data?: object }
 *
 * Initializes Firebase Admin once (service account JSON file or
 * FIREBASE_SERVICE_ACCOUNT env JSON string).
 */
const admin = require('firebase-admin');
const fs = require('fs');
const path = require('path');

function getServiceAccount() {
  // Prefer env (safer on Vercel). Fallback to local JSON file.
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    try {
      return JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    } catch (e) {
      console.error('Invalid FIREBASE_SERVICE_ACCOUNT env JSON');
    }
  }
  const candidates = [
    path.join(process.cwd(), 'firebase-service-account.json'),
    path.join(__dirname, '..', 'firebase-service-account.json'),
    path.join(__dirname, 'firebase-service-account.json')
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        return JSON.parse(fs.readFileSync(p, 'utf8'));
      }
    } catch (e) {}
  }
  return null;
}

function initAdmin() {
  if (admin.apps && admin.apps.length) return admin.app();
  const sa = getServiceAccount();
  if (!sa) {
    throw new Error('Firebase service account not configured');
  }
  return admin.initializeApp({
    credential: admin.credential.cert(sa)
  });
}

function toStringData(data) {
  const out = {};
  if (!data || typeof data !== 'object') return out;
  Object.keys(data).forEach((k) => {
    const v = data[k];
    if (v === undefined || v === null) return;
    out[k] = typeof v === 'string' ? v : String(v);
  });
  return out;
}

module.exports = async function handler(req, res) {
  // CORS for same-origin / webview clients
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  try {
    initAdmin();
  } catch (e) {
    console.error(e);
    return res.status(500).json({ ok: false, error: 'Admin init failed' });
  }

  const body = req.body || {};
  let tokens = Array.isArray(body.tokens) ? body.tokens : [];
  tokens = tokens
    .map((t) => (typeof t === 'string' ? t.trim() : ''))
    .filter(Boolean);
  // de-dupe
  tokens = Array.from(new Set(tokens));

  const title = typeof body.title === 'string' ? body.title : 'GoChat';
  const text = typeof body.body === 'string' ? body.body : '';
  const data = toStringData(body.data);

  if (!tokens.length) {
    return res.status(400).json({ ok: false, error: 'No tokens', successCount: 0, failureCount: 0 });
  }

  // FCM allows max 500 tokens per multicast
  const chunks = [];
  for (let i = 0; i < tokens.length; i += 500) {
    chunks.push(tokens.slice(i, i + 500));
  }

  let successCount = 0;
  let failureCount = 0;
  const invalidTokens = [];

  for (const chunk of chunks) {
    try {
      const message = {
        tokens: chunk,
        notification: {
          title: title,
          body: text
        },
        data: data,
        android: {
          priority: 'high',
          notification: {
            sound: 'default',
            channelId: 'gochat_messages',
            defaultVibrateTimings: true,
            vibrateTimingsMillis: [200, 100, 200]
          }
        },
        apns: {
          payload: {
            aps: {
              sound: 'default'
            }
          }
        }
      };

      const resp = await admin.messaging().sendEachForMulticast(message);
      successCount += resp.successCount || 0;
      failureCount += resp.failureCount || 0;

      if (resp.responses) {
        resp.responses.forEach((r, idx) => {
          if (r.success) return;
          const code = r.error && r.error.code ? String(r.error.code) : '';
          if (
            code.includes('registration-token-not-registered') ||
            code.includes('invalid-registration-token') ||
            code.includes('invalid-argument')
          ) {
            invalidTokens.push(chunk[idx]);
          }
        });
      }
    } catch (e) {
      console.error('sendEachForMulticast error', e);
      failureCount += chunk.length;
    }
  }

  return res.status(200).json({
    ok: true,
    successCount,
    failureCount,
    invalidTokens
  });
};
