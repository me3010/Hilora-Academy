import mongoose from 'mongoose'
import { MODEL_OPTIONS } from '../config/constants.js'
import { sanitizeDoc } from '../config/constants.js'

export const normalizeStringArray = (arr) => {
  if (!Array.isArray(arr)) return []
  return [
    ...new Set(
      arr
        .filter((item) => typeof item === 'string')
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean),
    ),
  ]
}

const courseSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: [true, 'Course title is required'],
      trim: true,
      minlength: [2, 'Course title must be at least 2 characters'],
      maxlength: [160, 'Course title cannot exceed 160 characters'],
    },
    type: {
      type: String,
      required: [true, 'Course type is required'],
      trim: true,
      lowercase: true,
      minlength: [2, 'Course type must be at least 2 characters'],
      maxlength: [80, 'Course type cannot exceed 80 characters'],
    },
    categories: {
      type: [String],
      default: [],
    },
    description: {
      type: String,
      trim: true,
      maxlength: [1000, 'Description cannot exceed 1000 characters'],
      default: '',
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  MODEL_OPTIONS,
)

courseSchema.set('toJSON', { transform: sanitizeDoc })
courseSchema.set('toObject', { transform: sanitizeDoc })

courseSchema.pre('save', function () {
  if (this.isModified('categories')) {
    this.categories = normalizeStringArray(this.categories)
  }
})

courseSchema.index({ isActive: 1, type: 1 })

export const Course =
  mongoose.models.Course || mongoose.model('Course', courseSchema)
