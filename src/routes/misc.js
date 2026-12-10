import { Router } from 'express';
import { z } from 'zod';
import { Project, Update, Request, Notification, Device, WORK_TYPES, TRADES, PROJECT_STATUSES, REQUEST_TYPES } from '../models/index.js';
import { authenticate } from '../middleware/auth.js';
import { visibleProjectsFilter, assertObjectId } from '../services/access.js';
import { forbidden, startOfDay, validate } from '../utils/http.js';

// ---------- Meta: option lists shared by both apps ----------

export const metaRouter = Router();
metaRouter.get('/', (_req, res) => {
  res.json({ workTypes: WORK_TYPES, trades: TRADES, projectStatuses: PROJECT_STATUSES, requestTypes: REQUEST_TYPES });
});

// ---------- Dashboard ----------

export const dashboardRouter = Router();
dashboardRouter.use(authenticate);

dashboardRouter.get('/', async (req, res) => {
  const actor = req.actor;
  const projects = await Project.find(visibleProjectsFilter(actor)).select('name location coverImage status progress lastUpdateAt');
  const ids = projects.map((p) => p._id);
  const weekAgo = new Date(Date.now() - 7 * 86_400_000);
  const today = startOfDay();

  const [totalUpdates, updatesThisWeek] = await Promise.all([
    Update.countDocuments({ project: { $in: ids } }),
    Update.countDocuments({ project: { $in: ids }, createdAt: { $gte: weekAgo } }),
  ]);
  const base = {
    activeProjects: projects.filter((p) => p.status === 'in_progress').length,
    totalProjects: projects.length,
    totalUpdates,
    updatesThisWeek,
  };

  if (actor.role === 'engineer') {
    const [newRequests, openRequests] = await Promise.all([
      Request.countDocuments({ engineer: actor.doc._id, status: 'new' }),
      Request.countDocuments({ engineer: actor.doc._id, status: { $ne: 'done' } }),
    ]);
    const needsUpdate = projects
      .filter((p) => p.status === 'in_progress' && (!p.lastUpdateAt || p.lastUpdateAt < today))
      .map((p) => p.toJSON());
    return res.json({ ...base, newRequests, openRequests, needsUpdate });
  }
  if (actor.role === 'client') {
    const openRequests = await Request.countDocuments({ client: actor.doc._id, status: { $ne: 'done' } });
    return res.json({ ...base, openRequests });
  }
  res.json(base);
});

// ---------- Notifications ----------

export const notificationsRouter = Router();
notificationsRouter.use(authenticate, (req, _res, next) => {
  if (req.actor.kind !== 'user') throw forbidden();
  next();
});

notificationsRouter.get('/', async (req, res) => {
  const [items, unread] = await Promise.all([
    Notification.find({ user: req.actor.doc._id }).sort({ createdAt: -1 }).limit(50),
    Notification.countDocuments({ user: req.actor.doc._id, read: false }),
  ]);
  res.json({ notifications: items.map((n) => n.toJSON()), unread });
});

// Push: the app registers its Firebase token after login and removes it on logout.
const deviceSchema = z.object({
  // Firebase Installation ID (FID) from the app; legacy FCM tokens are longer but also accepted.
  token: z.string().trim().min(10, 'Invalid device token').max(4096),
  platform: z.enum(['android', 'ios', 'other']).optional().default('other'),
});

notificationsRouter.post('/devices', async (req, res) => {
  const { token, platform } = validate(deviceSchema, req.body);
  // Upsert by token: if someone else used this phone before, it now belongs to this account.
  await Device.updateOne(
    { token },
    { $set: { user: req.actor.doc._id, app: req.actor.role, platform, lastSeenAt: new Date() } },
    { upsert: true },
  );
  res.status(201).json({ ok: true });
});

notificationsRouter.delete('/devices', async (req, res) => {
  const { token } = validate(deviceSchema.pick({ token: true }), req.body);
  await Device.deleteOne({ token, user: req.actor.doc._id });
  res.json({ ok: true });
});

notificationsRouter.post('/read-all', async (req, res) => {
  await Notification.updateMany({ user: req.actor.doc._id, read: false }, { read: true });
  res.json({ unread: 0 });
});

notificationsRouter.post('/:id/read', async (req, res) => {
  assertObjectId(req.params.id, 'notification id');
  await Notification.updateOne({ _id: req.params.id, user: req.actor.doc._id }, { read: true });
  const unread = await Notification.countDocuments({ user: req.actor.doc._id, read: false });
  res.json({ unread });
});
