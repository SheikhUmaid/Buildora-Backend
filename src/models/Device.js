import mongoose from 'mongoose';
import { toJsonPlugin } from '../utils/serialize.js';

/**
 * A phone that can receive push notifications. `token` is its Firebase Installation ID (FID),
 * the direct-send target for Firebase Cloud Messaging. A token belongs to whoever last logged in on that phone, so it is re-pointed on every register.
 */
const deviceSchema = new mongoose.Schema(
  {
    token: { type: String, required: true, unique: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    platform: { type: String, enum: ['android', 'ios', 'other'], default: 'other' },
    app: { type: String, enum: ['client', 'engineer'], required: true },
    lastSeenAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

deviceSchema.plugin(toJsonPlugin);

export const Device = mongoose.model('Device', deviceSchema);
