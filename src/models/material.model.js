import mongoose from 'mongoose'
import { MODEL_OPTIONS } from '../config/constants.js'
import { Course, normalizeStringArray } from './course.model.js'

import { sanitizeDoc } from '../config/constants.js'

const materialSchema = new mongoose.Schema(
  {
    courseId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Course',
      required: [true, 'Course ID is required'],
    },
    category: {
      type: String,
      required: [true, 'Category is required'],
      trim: true,
      lowercase: true,
      maxlength: [100, 'Category cannot exceed 100 characters'],
    },
    gradeLevel: {
      type: String,
      required: [true, 'Grade level is required'],
      trim: true,
      lowercase: true,
      maxlength: [100, 'Grade level cannot exceed 100 characters'],
    },
    title: {
      type: String,
      required: [true, 'Material title is required'],
      trim: true,
      minlength: [2, 'Title must be at least 2 characters'],
      maxlength: [200, 'Title cannot exceed 200 characters'],
    },
    kind: {
      type: String,
      required: [true, 'Material kind is required'],
      trim: true,
      lowercase: true,
      maxlength: [50, 'Material kind cannot exceed 50 characters'],
    },
    urls: {
      type: [
        {
          type: String,
          trim: true,
          maxlength: [2048, 'URL cannot exceed 2048 characters'],
        },
      ],
      required: [true, 'At least one file or media URL is required'],
      validate: {
        validator: (arr) => Array.isArray(arr) && arr.length > 0,
        message: 'At least one URL is required',
      },
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  MODEL_OPTIONS,
)

materialSchema.set('toJSON', { transform: sanitizeDoc })
materialSchema.set('toObject', { transform: sanitizeDoc })

materialSchema.pre('save', async function () {
  if (!this.isModified('courseId') && !this.isModified('category')) return

  const course = await Course.findById(this.courseId)
    .select('categories isActive')
    .lean()

  if (!course) {
    throw new Error('Referenced course does not exist')
  }

  const allowedCategories = normalizeStringArray(course.categories)
  const normalizedCategory = String(this.category || '')
    .trim()
    .toLowerCase()

  if (!allowedCategories.includes(normalizedCategory)) {
    throw new Error(
      `Category "${normalizedCategory}" is not valid for this course`,
    )
  }

  this.category = normalizedCategory
})

materialSchema.index({ isActive: 1, courseId: 1, category: 1, gradeLevel: 1 })
materialSchema.index({ isActive: 1, gradeLevel: 1, kind: 1 })

export const Material =
  mongoose.models.Material || mongoose.model('Material', materialSchema)
