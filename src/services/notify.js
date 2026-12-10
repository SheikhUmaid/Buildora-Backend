import { Notification, User } from '../models/index.js';
import { pushNotifications } from './push.js';

/**
 * Store in-app notifications and push them to the recipients' phones.
 * Users who turned notifications off in their profile get neither.
 * Pass `except` to skip the person who caused the event.
 */
export async function notify(userIds, payload, { except } = {}) {
  const ids = [...new Set((Array.isArray(userIds) ? userIds : [userIds]).filter(Boolean).map(String))].filter(
    (id) => id !== String(except ?? ''),
  );
  if (!ids.length) return;
  try {
    const enabled = await User.find({ _id: { $in: ids }, notificationsEnabled: true }).select('_id');
    if (!enabled.length) return;
    const docs = await Notification.insertMany(enabled.map((u) => ({ ...payload, user: u._id })));
    // Don't make the request wait for Firebase.
    pushNotifications(docs);
  } catch (err) {
    // Notifications are best effort; never fail the main request because of them.
    console.error('notify failed', err);
  }
}
