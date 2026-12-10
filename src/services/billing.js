import { config } from '../config.js';
import { Project, User, Payment } from '../models/index.js';
import { HttpError } from '../utils/http.js';

const { freeProjects, planDays } = config.billing;

export const planActive = (user) => Boolean(user?.planExpiresAt && user.planExpiresAt > new Date());

/** How many projects the engineer owns and whether they may create another. */
export async function projectQuota(user) {
  const used = await Project.countDocuments({ engineer: user._id });
  const active = planActive(user);
  return { used, freeLimit: freeProjects, unlimited: active, canCreate: active || used < freeProjects };
}

// ---------- Read-only projects after the plan ends ----------
//
// Without an active plan an engineer keeps `freeProjects` fully usable projects; the rest are
// read-only (viewable, deletable, but nothing new can be added) until the plan is renewed.
// The ones that stay usable: ongoing work first, then on hold, then completed; newest first.

const STATUS_RANK = { in_progress: 0, on_hold: 1, completed: 2 };

function byKeepPriority(a, b) {
  const r = (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9);
  return r || b.createdAt - a.createdAt;
}

/** Ids (strings) of read-only projects for the given engineers. */
export async function readOnlyProjectIds(engineerIds) {
  const ids = [...new Set(engineerIds.map(String))];
  if (!ids.length) return new Set();
  const lapsed = (await User.find({ _id: { $in: ids } }).select('planExpiresAt'))
    .filter((u) => !planActive(u))
    .map((u) => u._id);
  if (!lapsed.length) return new Set();
  const projects = await Project.find({ engineer: { $in: lapsed } }).select('engineer status createdAt');
  const byEngineer = new Map();
  for (const p of projects) {
    const k = p.engineer.toString();
    if (!byEngineer.has(k)) byEngineer.set(k, []);
    byEngineer.get(k).push(p);
  }
  const locked = new Set();
  for (const list of byEngineer.values()) {
    list.sort(byKeepPriority).slice(freeProjects).forEach((p) => locked.add(p._id.toString()));
  }
  return locked;
}

export async function isProjectReadOnly(project) {
  return (await readOnlyProjectIds([project.engineer._id ?? project.engineer])).has(project._id.toString());
}

/** Throw if nothing may be added to or changed in this project right now. Neutral wording for the apps. */
export async function assertProjectWritable(project) {
  if (await isProjectReadOnly(project)) {
    throw new HttpError(403, 'This project is read-only right now.', { code: 'PROJECT_READ_ONLY' });
  }
}

/**
 * Middleware for project creation. The message is deliberately neutral: the mobile app
 * shows it as-is and must not mention payments.
 */
export async function requireProjectQuota(req, _res, next) {
  const { canCreate } = await projectQuota(req.actor.doc);
  if (!canCreate) {
    throw new HttpError(403, "You've reached the project limit for your account.", { code: 'PROJECT_LIMIT' });
  }
  next();
}

/**
 * Mark an order paid and extend the engineer's plan by `planDays`. Safe to call more than once
 * for the same order (checkout callback and webhook can both arrive): only the first call extends.
 */
export async function markOrderPaid(orderId, paymentId) {
  const payment = await Payment.findOneAndUpdate(
    { orderId, status: 'created' },
    { status: 'paid', paymentId, paidAt: new Date() },
    { returnDocument: 'after' },
  );
  if (!payment) return Payment.findOne({ orderId }); // already processed, or unknown order

  const user = await User.findById(payment.user);
  if (!user) return payment;
  const now = new Date();
  const start = planActive(user) ? user.planExpiresAt : now; // renewals stack on the remaining time
  const end = new Date(start.getTime() + planDays * 86_400_000);
  user.planExpiresAt = end;
  await user.save();

  payment.periodStart = start;
  payment.periodEnd = end;
  await payment.save();
  return payment;
}
