import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { Device, Notification } from '../models/index.js';

/**
 * Push delivery through Firebase Cloud Messaging (Android + iOS).
 *
 * Credentials (Firebase console > Project settings > Service accounts > Generate new private key), either:
 *   FIREBASE_SERVICE_ACCOUNT=./firebase-service-account.json   (path, default shown)
 *   FIREBASE_SERVICE_ACCOUNT_JSON={...}                          (the JSON itself, handy on hosts)
 * Without credentials push is skipped and the in-app notification list keeps working.
 */
const DEFAULT_PATH = fileURLToPath(new URL('../../firebase-service-account.json', import.meta.url));
export const ANDROID_CHANNEL_ID = 'biltora_updates';

let messaging; // undefined = not tried yet, null = not configured
let override; // test hook

function loadCredentials() {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) return JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
  const file = process.env.FIREBASE_SERVICE_ACCOUNT || DEFAULT_PATH;
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function getClient() {
  if (override !== undefined) return override;
  if (messaging !== undefined) return messaging;
  try {
    const credentials = loadCredentials();
    if (!credentials) {
      console.warn('[push] Firebase service account not configured; push notifications are off.');
      messaging = null;
      return null;
    }
    const app = getApps()[0] ?? initializeApp({ credential: cert(credentials) });
    messaging = getMessaging(app);
    console.log(`[push] Firebase Cloud Messaging ready (project ${credentials.project_id}).`);
  } catch (err) {
    console.error('[push] Could not initialise Firebase:', err.message);
    messaging = null;
  }
  return messaging;
}

export const pushConfigured = () => Boolean(getClient());

/** Tests only: replace the FCM client (pass undefined to restore). */
export function setPushClientForTests(client) {
  override = client;
}

// Errors that mean the app was uninstalled, logged out or the ID is otherwise dead.
const DEAD_TOKEN_CODES = new Set([
  'messaging/installation-id-not-registered',
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
]);

const str = (v) => (v == null ? '' : String(v));

// `token` is the app's Firebase Installation ID (FID), sent by firebase_messaging's onRegistered.
function buildMessage(notification, token, badge) {
  return {
    fid: token,
    notification: { title: notification.title, body: notification.body || undefined },
    // Everything the app needs to open the right screen when the notification is tapped.
    data: {
      notificationId: str(notification._id),
      type: str(notification.type),
      projectId: str(notification.project),
      updateId: str(notification.update),
      requestId: str(notification.request),
    },
    android: {
      priority: 'high',
      notification: { channelId: ANDROID_CHANNEL_ID, color: '#F26B1D', sound: 'default', icon: 'ic_stat_biltora' },
    },
    apns: { payload: { aps: { sound: 'default', badge } } },
  };
}

/**
 * Send stored Notification documents to every registered phone of their users.
 * Best effort: errors are logged, dead tokens are removed, nothing is thrown.
 */
export async function pushNotifications(notifications) {
  try {
    const client = getClient();
    if (!client || !notifications?.length) return;

    const userIds = [...new Set(notifications.map((n) => str(n.user)))];
    const devices = await Device.find({ user: { $in: userIds } }).select('token user');
    if (!devices.length) return;

    const unread = {};
    await Promise.all(
      userIds.map(async (id) => {
        unread[id] = await Notification.countDocuments({ user: id, read: false });
      }),
    );

    const messages = [];
    for (const n of notifications) {
      for (const d of devices) {
        if (str(d.user) === str(n.user)) messages.push(buildMessage(n, d.token, unread[str(n.user)] ?? 0));
      }
    }

    const dead = new Set();
    for (let i = 0; i < messages.length; i += 500) {
      const batch = messages.slice(i, i + 500);
      const res = await client.sendEach(batch);
      res.responses.forEach((r, j) => {
        if (r.success) return;
        if (DEAD_TOKEN_CODES.has(r.error?.code)) dead.add(batch[j].fid);
        else console.warn('[push] send failed:', r.error?.code, r.error?.message);
      });
    }
    if (dead.size) await Device.deleteMany({ token: { $in: [...dead] } });
  } catch (err) {
    console.error('[push] delivery failed', err);
  }
}
