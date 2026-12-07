import mongoose from 'mongoose';
import { toJsonPlugin } from '../utils/serialize.js';

/** One Razorpay order for the monthly plan. Marked paid once its signature (or webhook) is verified. */
const paymentSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    orderId: { type: String, required: true, unique: true }, // Razorpay order_...
    paymentId: { type: String, default: '' }, // Razorpay pay_...
    amount: { type: Number, required: true }, // paise
    currency: { type: String, default: 'INR' },
    status: { type: String, enum: ['created', 'paid'], default: 'created', index: true },
    paidAt: Date,
    periodStart: Date,
    periodEnd: Date,
  },
  { timestamps: true },
);

paymentSchema.plugin(toJsonPlugin);

export const Payment = mongoose.model('Payment', paymentSchema);
