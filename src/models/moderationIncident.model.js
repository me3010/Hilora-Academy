import mongoose from 'mongoose'
import { MODEL_OPTIONS, sanitizeDoc } from '../config/constants.js'

const moderationIncidentSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User ID is required'],
    },
    idempotencyKey: {
      type: String,
      trim: true,
      default: undefined,
    },
    classId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ClassSession',
      default: null,
    },
    conversationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Conversation',
      default: null,
    },
    messageId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Message',
      default: null,
    },
    source: {
      type: String,
      enum: ['chat_text', 'chat_media', 'live_audio_stt', 'camera_monitor'],
      required: [true, 'Violation source is required'],
    },
    detectedContent: {
      type: String,
      trim: true,
      maxlength: [3000, 'Detected content cannot exceed 3000 characters'],
      default: '',
    },
    matchedRule: {
      type: String,
      trim: true,
      maxlength: [300, 'Matched rule cannot exceed 300 characters'],
      required: [true, 'Matched rule is required'],
    },
    actionTaken: {
      type: String,
      enum: ['warning', 'session_ban', 'account_ban'],
      required: [true, 'Action taken is required'],
    },
    removedFromConversations: {
      type: Boolean,
      default: false,
    },
    reviewedByAdmin: {
      type: Boolean,
      default: false,
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
  },
  MODEL_OPTIONS,
)

moderationIncidentSchema.set('toJSON', { transform: sanitizeDoc })
moderationIncidentSchema.set('toObject', { transform: sanitizeDoc })

moderationIncidentSchema.index(
  { idempotencyKey: 1 },
  { unique: true, sparse: true },
)
moderationIncidentSchema.index({ userId: 1, createdAt: -1 })
moderationIncidentSchema.index({ actionTaken: 1, reviewedByAdmin: 1 })
moderationIncidentSchema.index({ conversationId: 1, createdAt: -1 })
moderationIncidentSchema.index({ classId: 1, createdAt: -1 })

export const ModerationIncident =
  mongoose.models.ModerationIncident ||
  mongoose.model('ModerationIncident', moderationIncidentSchema)
