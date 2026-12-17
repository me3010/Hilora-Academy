import mongoose from 'mongoose'
import { MODEL_OPTIONS, sanitizeDoc } from '../config/constants.js'

const subscriptionLedgerSchema = new mongoose.Schema(
  {
    studentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    classSessionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ClassSession',
      default: null,
    },
    idempotencyKey: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    entryType: {
      type: String,
      enum: ['grant', 'renew', 'deduct', 'refund', 'adjust'],
      required: true,
    },
    creditsDelta: {
      type: Number,
      required: true,
    },
    balanceBefore: {
      type: Number,
      required: true,
    },
    balanceAfter: {
      type: Number,
      required: true,
    },
    previousExpiresAt: {
      type: Date,
      default: null,
    },
    newExpiresAt: {
      type: Date,
      default: null,
    },
    actorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    reason: {
      type: String,
      trim: true,
      default: '',
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  MODEL_OPTIONS,
)

subscriptionLedgerSchema.set('toJSON', { transform: sanitizeDoc })
subscriptionLedgerSchema.set('toObject', { transform: sanitizeDoc })

subscriptionLedgerSchema.index({ studentId: 1, createdAt: -1 })

export const SubscriptionLedger =
  mongoose.models.SubscriptionLedger ||
  mongoose.model('SubscriptionLedger', subscriptionLedgerSchema)
