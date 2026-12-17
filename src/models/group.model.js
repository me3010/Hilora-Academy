import crypto from 'node:crypto'
import mongoose from 'mongoose'
import { MODEL_OPTIONS } from '../config/constants.js'
import { sanitizeDoc } from '../config/constants.js'

const VALID_DAYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
]

const generateGroupCode = () => {
  const randomPart = crypto.randomBytes(3).toString('hex').toUpperCase()
  return `GRP-${randomPart}`
}

const groupSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Group name is required'],
      trim: true,
      minlength: [2, 'Group name must be at least 2 characters'],
      maxlength: [160, 'Group name cannot exceed 160 characters'],
    },
    code: {
      type: String,
      trim: true,
      uppercase: true,
      unique: true,
    },
    groupType: {
      type: String,
      enum: ['private', 'group'],
      required: [true, 'Group type is required'],
    },
    courseId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Course',
      required: [true, 'Course ID is required'],
    },
    gradeLevel: {
      type: String,
      trim: true,
      lowercase: true,
      maxlength: [100, 'Grade level cannot exceed 100 characters'],
      default: '',
    },
    teacherId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Teacher ID is required'],
    },
    studentIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    recurringSchedule: [
      {
        day: {
          type: String,
          enum: VALID_DAYS,
          required: [true, 'Day name is required'],
          trim: true,
          lowercase: true,
        },
        startTimeUtc: {
          type: String,
          trim: true,
          required: [true, 'Start time is required'],
        },
        durationMinutes: {
          type: Number,
          default: 60,
          min: [15, 'Duration must be at least 15 minutes'],
        },
      },
    ],
    daysPerWeek: {
      type: Number,
      default: 0,
      min: [0, 'Days per week cannot be negative'],
      max: [7, 'Days per week cannot exceed 7'],
    },
    conversationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Conversation',
      default: null,
    },
    status: {
      type: String,
      enum: ['active', 'archived'],
      default: 'active',
    },
  },
  MODEL_OPTIONS,
)

groupSchema.set('toJSON', { transform: sanitizeDoc })
groupSchema.set('toObject', { transform: sanitizeDoc })

groupSchema.pre('save', async function () {
  if (Array.isArray(this.studentIds)) {
    const seen = new Set()
    this.studentIds = this.studentIds.filter((id) => {
      const key = String(id)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }

  if (Array.isArray(this.recurringSchedule)) {
    const uniqueDays = new Set(
      this.recurringSchedule
        .map((item) =>
          typeof item?.day === 'string' ? item.day.trim().toLowerCase() : '',
        )
        .filter(Boolean),
    )
    this.daysPerWeek = uniqueDays.size
  } else {
    this.daysPerWeek = 0
  }

  if (this.code && typeof this.code === 'string') {
    this.code = this.code.trim().toUpperCase()
    return
  }

  const GroupModel =
    mongoose.models.Group || mongoose.model('Group', groupSchema)
  let candidate = generateGroupCode()
  let exists = await GroupModel.exists({ code: candidate })

  let attempts = 0
  while (exists && attempts < 5) {
    candidate = generateGroupCode()
    exists = await GroupModel.exists({ code: candidate })
    attempts += 1
  }

  this.code = candidate
})

groupSchema.index({ courseId: 1, status: 1 })
groupSchema.index({ teacherId: 1, status: 1 })
groupSchema.index({ studentIds: 1 })

export const Group =
  mongoose.models.Group || mongoose.model('Group', groupSchema)
