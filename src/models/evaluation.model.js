import mongoose from 'mongoose'
import { MODEL_OPTIONS } from '../config/constants.js'

const evaluationSchema = new mongoose.Schema(
  {
    evaluationType: {
      type: String,
      enum: ['teacher_rating', 'student_evaluation'],
      required: [true, 'Evaluation type is required'],
    },
    reviewerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Reviewer ID is required'],
    },
    targetUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Target user ID is required'],
    },
    classSessionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ClassSession',
      default: null,
    },
    rating: {
      type: Number,
      min: [1, 'Rating must be at least 1'],
      max: [5, 'Rating cannot exceed 5'],
      default: null,
    },
    criteria: {
      clarity: { type: Number, min: 1, max: 5, default: null },
      punctuality: { type: Number, min: 1, max: 5, default: null },
      engagement: { type: Number, min: 1, max: 5, default: null },
      homeworkCompletion: { type: Number, min: 1, max: 5, default: null },
    },
    comment: {
      type: String,
      trim: true,
      maxlength: [1000, 'Comment cannot exceed 1000 characters'],
      default: '',
    },
    isVisible: {
      type: Boolean,
      default: true,
    },
  },
  MODEL_OPTIONS,
)

evaluationSchema.index({ targetUserId: 1, evaluationType: 1, createdAt: -1 })
evaluationSchema.index(
  { reviewerId: 1, targetUserId: 1, classSessionId: 1, evaluationType: 1 },
  { unique: true, sparse: true },
)

export const Evaluation =
  mongoose.models.Evaluation || mongoose.model('Evaluation', evaluationSchema)
