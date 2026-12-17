import mongoose from 'mongoose'
import { MODEL_OPTIONS, sanitizeDoc } from '../config/constants.js'

const conversationSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: [
        'private_session',
        'group_session',
        'admin_supervisor',
        'admin_teachers',
      ],
      required: [true, 'Conversation type is required'],
    },
    title: {
      type: String,
      required: [true, 'Conversation title is required'],
      trim: true,
      minlength: [2, 'Title must be at least 2 characters'],
      maxlength: [180, 'Title cannot exceed 180 characters'],
    },
    courseId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Course',
      default: null,
    },
    groupId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Group',
      default: null,
    },
    isSystemManaged: {
      type: Boolean,
      default: false,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    participants: [
      {
        userId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User',
          required: true,
        },
        role: {
          type: String,
          enum: ['admin_owner', 'supervisor', 'teacher', 'student', 'parent'],
          required: true,
        },
        joinedAt: {
          type: Date,
          default: Date.now,
        },
      },
    ],
    lastMessage: {
      text: { type: String, trim: true, default: '' },
      senderId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        default: null,
      },
      sentAt: { type: Date, default: null },
    },
    isArchived: {
      type: Boolean,
      default: false,
    },
  },
  MODEL_OPTIONS,
)

conversationSchema.set('toJSON', { transform: sanitizeDoc })
conversationSchema.set('toObject', { transform: sanitizeDoc })

conversationSchema.pre('save', function () {
  if (Array.isArray(this.participants)) {
    const seen = new Set()
    this.participants = this.participants.filter((participant) => {
      if (!participant?.userId) return false
      const key = String(participant.userId)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }
})

conversationSchema.index({ 'participants.userId': 1, updatedAt: -1 })
conversationSchema.index({ type: 1, groupId: 1 })
conversationSchema.index({ type: 1, isSystemManaged: 1 })

export const Conversation =
  mongoose.models.Conversation ||
  mongoose.model('Conversation', conversationSchema)
