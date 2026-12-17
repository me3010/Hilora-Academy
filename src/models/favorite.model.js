import mongoose from 'mongoose'
import { MODEL_OPTIONS } from '../config/constants.js'

const favoriteSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User ID is required'],
    },
    targetUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Target user ID is required'],
    },
    favoriteType: {
      type: String,
      enum: ['favorite_teacher', 'favorite_student'],
      required: [true, 'Favorite type is required'],
    },
    hasNote: {
      type: Boolean,
      default: false,
    },
    note: {
      type: String,
      trim: true,
      maxlength: [300, 'Note cannot exceed 300 characters'],
      default: null,
    },
  },
  MODEL_OPTIONS,
)

favoriteSchema.index(
  { userId: 1, targetUserId: 1, favoriteType: 1 },
  { unique: true },
)
favoriteSchema.index({ userId: 1, favoriteType: 1, createdAt: -1 })

export const Favorite =
  mongoose.models.Favorite || mongoose.model('Favorite', favoriteSchema)
