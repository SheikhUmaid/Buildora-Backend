import crypto from 'node:crypto';
import { config } from '../config.js';
import { HttpError } from '../utils/http.js';

const { razorpayKeyId, razorpayKeySecret, razorpayWebhookSecret } = config.billing;

export const razorpayConfigured = () => Boolean(razorpayKeyId && razorpayKeySecret);

/** Create a Razorpay order (https://razorpay.com/docs/api/orders/create/). */
export async function createOrder({ amount, currency, receipt, notes }) {
  if (!razorpayConfigured()) throw new HttpError(503, 'Payments are not set up yet. Please try again later.');
  const auth = Buffer.from(`${razorpayKeyId}:${razorpayKeySecret}`).toString('base64');
  let res;
  try {
    res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount, currency, receipt, notes }),
    });
  } catch (err) {
    console.error('[razorpay] network error', err);
    throw new HttpError(502, 'Could not reach the payment provider. Please try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error('[razorpay] order failed', res.status, data);
    throw new HttpError(502, 'Could not start the payment. Please try again.');
  }
  return data;
}

function safeEqualHex(expected, given) {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(given ?? ''), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Checkout success handler signature: HMAC_SHA256(order_id|payment_id, key_secret). */
export function verifyPaymentSignature(orderId, paymentId, signature) {
  const expected = crypto.createHmac('sha256', razorpayKeySecret).update(`${orderId}|${paymentId}`).digest('hex');
  return safeEqualHex(expected, signature);
}

/** Webhook signature: HMAC_SHA256(raw body, webhook secret). */
export function verifyWebhookSignature(rawBody, signature) {
  if (!razorpayWebhookSecret || !rawBody) return false;
  const expected = crypto.createHmac('sha256', razorpayWebhookSecret).update(rawBody).digest('hex');
  return safeEqualHex(expected, signature);
}
