import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { Payment, User } from '../models/index.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { planActive, projectQuota, markOrderPaid, readOnlyProjectIds } from '../services/billing.js';
import { createOrder, razorpayConfigured, verifyPaymentSignature, verifyWebhookSignature } from '../services/razorpay.js';
import { validate, badRequest, notFound } from '../utils/http.js';

/** Plan purchase for engineers. Used only by the website (web/), never by the mobile apps. */
const router = Router();
const { planPricePaise, planDays, currency } = config.billing;

async function statusJson(user) {
  const [quota, locked] = await Promise.all([projectQuota(user), readOnlyProjectIds([user._id])]);
  return {
    plan: {
      active: planActive(user),
      expiresAt: user.planExpiresAt ?? null,
      price: planPricePaise / 100,
      currency,
      days: planDays,
    },
    projects: { used: quota.used, freeLimit: quota.freeLimit, canCreate: quota.canCreate, readOnly: locked.size },
    paymentsEnabled: razorpayConfigured(),
  };
}

// ---------- Razorpay webhook (no auth; verified by signature) ----------
// Dashboard > Webhooks: URL https://<api>/api/billing/webhook, event "order.paid".
// Covers the case where the payment succeeds but the browser closes before /verify runs.
router.post('/webhook', async (req, res) => {
  if (!verifyWebhookSignature(req.rawBody, req.get('x-razorpay-signature'))) {
    return res.status(400).json({ error: 'Invalid signature' });
  }
  const { event, payload } = req.body ?? {};
  if (event === 'order.paid' || event === 'payment.captured') {
    const pay = payload?.payment?.entity;
    const orderId = payload?.order?.entity?.id ?? pay?.order_id;
    if (orderId) await markOrderPaid(orderId, pay?.id ?? '');
  }
  res.json({ ok: true });
});

router.use(authenticate, requireRole('engineer'));

router.get('/status', async (req, res) => {
  res.json(await statusJson(req.actor.doc));
});

router.post('/order', async (req, res) => {
  const user = req.actor.doc;
  const order = await createOrder({
    amount: planPricePaise,
    currency,
    receipt: `pl_${user.id}_${Date.now().toString(36)}`.slice(0, 40),
    notes: { userId: user.id, plan: 'monthly' },
  });
  await Payment.create({ user: user._id, orderId: order.id, amount: order.amount, currency: order.currency });
  res.status(201).json({
    orderId: order.id,
    amount: order.amount,
    currency: order.currency,
    keyId: config.billing.razorpayKeyId,
    prefill: { name: user.name, email: user.email, contact: user.phone },
  });
});

const verifySchema = z.object({
  razorpay_order_id: z.string().min(1),
  razorpay_payment_id: z.string().min(1),
  razorpay_signature: z.string().min(1),
});

router.post('/verify', async (req, res) => {
  const data = validate(verifySchema, req.body);
  const payment = await Payment.findOne({ orderId: data.razorpay_order_id, user: req.actor.doc._id });
  if (!payment) throw notFound('Order not found');
  if (!verifyPaymentSignature(data.razorpay_order_id, data.razorpay_payment_id, data.razorpay_signature)) {
    throw badRequest('Payment could not be verified. If money was deducted it will be refunded by Razorpay.');
  }
  await markOrderPaid(data.razorpay_order_id, data.razorpay_payment_id);
  res.json(await statusJson(await User.findById(req.actor.doc._id)));
});

router.get('/payments', async (req, res) => {
  const payments = await Payment.find({ user: req.actor.doc._id, status: 'paid' }).sort({ paidAt: -1 }).limit(50);
  res.json({ payments: payments.map((p) => p.toJSON()) });
});

export default router;
