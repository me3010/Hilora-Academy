import mongoose from 'mongoose'
import { MODEL_OPTIONS, sanitizeDoc } from '../config/constants.js'

const attachmentSchema = new mongoose.Schema(
  {
    kind: {
      type: String,
      enum: ['image', 'video', 'file'],
      required: true,
    },
    url: {
      type: String,
      trim: true,
      required: true,
    },
    publicId: {
      type: String,
      trim: true,
      default: null,
    },
    mimeType: {
      type: String,
      trim: true,
      default: null,
    },
    sizeBytes: {
      type: Number,
      min: 0,
      default: 0,
    },
    durationSec: {
      type: Number,
      min: 0,
      default: 0,
    },
  },
  { _id: false },
)

const readReceiptSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    readAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false },
)

const deletedForUserSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    deletedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false },
)

const messageSchema = new mongoose.Schema(
  {
    conversationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Conversation',
      required: [true, 'Conversation ID is required'],
    },
    senderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Sender ID is required'],
    },
    messageType: {
      type: String,
      enum: ['text', 'image', 'audio', 'video', 'system'],
      default: 'text',
    },
    body: {
      type: String,
      trim: true,
      maxlength: [3000, 'Message cannot exceed 3000 characters'],
      default: '',
    },
    voiceRecord: {
      url: { type: String, trim: true, default: null },
      storageKey: { type: String, trim: true, default: null },
      durationSec: { type: Number, default: 0, min: 0 },
      mimeType: { type: String, trim: true, default: 'audio/mp3' },
    },
    attachments: {
      type: [attachmentSchema],
      default: [],
    },
    moderationStatus: {
      type: String,
      enum: ['clean', 'flagged', 'blocked'],
      default: 'clean',
    },
    flaggedKeywords: {
      type: [String],
      default: [],
    },
    readBy: {
      type: [readReceiptSchema],
      default: [],
    },
    isEdited: {
      type: Boolean,
      default: false,
    },
    editedAt: {
      type: Date,
      default: null,
    },
    deletedForUsers: {
      type: [deletedForUserSchema],
      default: [],
    },
    isDeletedForEveryone: {
      type: Boolean,
      default: false,
    },
    deletedForEveryoneAt: {
      type: Date,
      default: null,
    },
    deletedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    deleteScope: {
      type: String,
      enum: ['none', 'for_me', 'for_everyone'],
      default: 'none',
    },
  },
  MODEL_OPTIONS,
)

messageSchema.set('toJSON', { transform: sanitizeDoc })
messageSchema.set('toObject', { transform: sanitizeDoc })

messageSchema.pre('validate', function () {
  if (this.messageType === 'system') {
    return
  }

  const hasText = typeof this.body === 'string' && this.body.trim().length > 0
  const hasVoice = Boolean(
    this.voiceRecord?.url || this.voiceRecord?.storageKey,
  )
  const hasAttachments =
    Array.isArray(this.attachments) && this.attachments.length > 0

  if (this.messageType === 'text' && !hasText && !hasVoice && !hasAttachments) {
    this.invalidate('body', 'Text message cannot be empty')
    return
  }

  if (
    this.messageType === 'audio' &&
    !hasVoice &&
    !hasAttachments &&
    !hasText
  ) {
    this.invalidate(
      'voiceRecord.url',
      'Audio message requires a voice record URL, attachment, or text',
    )
    return
  }

  if (
    (this.messageType === 'image' || this.messageType === 'video') &&
    !hasAttachments &&
    !hasVoice &&
    !hasText
  ) {
    this.invalidate(
      'attachments',
      `${this.messageType} message requires at least one attachment, voice record, or text`,
    )
    return
  }

  if (!hasText && !hasVoice && !hasAttachments) {
    this.invalidate(
      'body',
      'Message must contain text, voice record, or an attachment',
    )
  }

  if (Array.isArray(this.flaggedKeywords) && this.flaggedKeywords.length > 0) {
    this.flaggedKeywords = [
      ...new Set(
        this.flaggedKeywords
          .map((k) => (typeof k === 'string' ? k.trim() : ''))
          .filter(Boolean),
      ),
    ]
  }

  if (Array.isArray(this.readBy) && this.readBy.length > 1) {
    const seenUsers = new Set()
    this.readBy = this.readBy.filter((entry) => {
      const uid = String(entry?.userId || '')
      if (!uid || seenUsers.has(uid)) return false
      seenUsers.add(uid)
      return true
    })
  }

  if (Array.isArray(this.deletedForUsers) && this.deletedForUsers.length > 1) {
    const seenDeletedUsers = new Set()
    this.deletedForUsers = this.deletedForUsers.filter((entry) => {
      const uid = String(entry?.userId || '')
      if (!uid || seenDeletedUsers.has(uid)) return false
      seenDeletedUsers.add(uid)
      return true
    })
  }
})

messageSchema.index({ conversationId: 1, createdAt: -1 })
messageSchema.index({ conversationId: 1, moderationStatus: 1, createdAt: -1 })
messageSchema.index({ senderId: 1, moderationStatus: 1 })
messageSchema.index({
  conversationId: 1,
  isDeletedForEveryone: 1,
  createdAt: -1,
})

export const Message =
  mongoose.models.Message || mongoose.model('Message', messageSchema)
