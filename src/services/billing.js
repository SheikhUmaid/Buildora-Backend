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
