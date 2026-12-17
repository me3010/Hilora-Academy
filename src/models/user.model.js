import bcrypt from 'bcrypt'
import mongoose from 'mongoose'
import validator from 'validator'
import { MODEL_OPTIONS, sanitizeDoc } from '../config/constants.js'

const isValidTimezone = (tz) => {
  if (!tz || typeof tz !== 'string') return false
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

const studentInfoSchema = new mongoose.Schema(
  {
    curriculum: {
      type: String,
      trim: true,
      lowercase: true,
      default: '',
    },
    gradeLevel: { type: String, trim: true, default: '' },
    guardianId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    subscription: {
      isSubscribed: { type: Boolean, default: false },
      planCode: { type: String, trim: true, default: '' },
      creditsBalance: { type: Number, default: 0, min: 0 },
      totalCreditsGranted: { type: Number, default: 0, min: 0 },
      autoRenew: { type: Boolean, default: false },
      expiresAt: { type: Date, default: null },
      renewedAt: { type: Date, default: null },
      activatedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        default: null,
      },
    },
    adminInternalNotes: { type: String, trim: true, default: '' },
    teacherInternalNotes: { type: String, trim: true, default: '' },
  },
  { _id: false },
)

const availabilitySlotSchema = new mongoose.Schema(
  {
    day: {
      type: String,
      enum: [
        'saturday',
        'sunday',
        'monday',
        'tuesday',
        'wednesday',
        'thursday',
        'friday',
      ],
      required: [true, 'Day is required'],
    },
    startTime: {
      type: String,
      trim: true,
      required: [true, 'Start time is required'],
      match: [/^([01]\d|2[0-3]):([0-5]\d)$/, 'Start time must be HH:mm'],
    },
    endTime: {
      type: String,
      trim: true,
      required: [true, 'End time is required'],
      match: [/^([01]\d|2[0-3]):([0-5]\d)$/, 'End time must be HH:mm'],
    },
  },
  { _id: false },
)

const teacherInfoSchema = new mongoose.Schema(
  {
    bio: { type: String, trim: true, maxlength: 1000, default: '' },
    hourlyRate: { type: Number, min: 0, default: 0 },
    status: { type: String, enum: ['active', 'inactive'], default: 'active' },
    cvUrl: {
      type: String,
      trim: true,
      default: null,
    },
    specialties: { type: [String], default: [] },
    supportedCurricula: { type: [String], default: [] },
    availabilitySlots: {
      type: [availabilitySlotSchema],
      default: [],
    },
  },
  { _id: false },
)

const guardianInfoSchema = new mongoose.Schema(
  {
    childrenIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    contactPreferences: {
      emailAlerts: { type: Boolean, default: true },
      dailySchedule7am: { type: Boolean, default: true },
      attendanceAlerts: { type: Boolean, default: true },
    },
  },
  { _id: false },
)

const userSchema = new mongoose.Schema(
  {
    fullName: {
      type: String,
      required: [true, 'Full name is required'],
      trim: true,
      minlength: [2, 'Full name must be at least 2 characters'],
      maxlength: [100, 'Full name cannot exceed 100 characters'],
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      trim: true,
      lowercase: true,
      unique: true,
      validate: {
        validator: (v) => validator.isEmail(v),
        message: 'Invalid email format',
      },
    },
    phone: {
      type: String,
      trim: true,
      default: null,
    },
    password: {
      type: String,
      required: function () {
        return !this.googleId
      },
      select: false,
      validate: {
        validator: function (value) {
          if (!value && this.googleId) return true
          return /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@#$!%*?&])[A-Za-z\d@#$!%*?&]{8,64}$/.test(
            value,
          )
        },
        message:
          'Password must be 8-64 characters and include uppercase, lowercase, number, and special character.',
      },
    },
    googleId: {
      type: String,
      trim: true,
      unique: true,
      sparse: true,
    },
    avatar: {
      type: String,
      trim: true,
      default:
        'https://i.pinimg.com/736x/3f/94/70/3f9470b34a8e3f526dbdb022f9f19cf7.jpg',
    },
    role: {
      type: String,
      trim: true,
      enum: {
        values: ['admin', 'supervisor', 'teacher', 'student', 'parent'],
        message: '{VALUE} is not a valid role',
      },
      default: 'student',
    },
    status: {
      type: String,
      trim: true,
      enum: {
        values: ['pending_approval', 'active', 'suspended', 'banned'],
        message: '{VALUE} is not a valid account status',
      },
      default: 'pending_approval',
    },
    isVerified: {
      type: Boolean,
      default: false,
    },
    country: {
      type: String,
      trim: true,
      uppercase: true,
      default: 'EG',
    },
    timezone: {
      type: String,
      trim: true,
      default: 'Africa/Cairo',
      validate: {
        validator: isValidTimezone,
        message: 'Invalid IANA timezone',
      },
    },
    studentInfo: {
      type: studentInfoSchema,
      default: () => ({}),
    },
    teacherInfo: {
      type: teacherInfoSchema,
      default: () => ({}),
    },
    guardianInfo: {
      type: guardianInfoSchema,
      default: () => ({}),
    },
    banReason: {
      type: String,
      trim: true,
      maxlength: [500, 'Ban reason cannot exceed 500 characters'],
      default: null,
    },
    bannedAt: {
      type: Date,
      default: null,
    },
    bannedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    passwordChangedAt: {
      type: Date,
      default: null,
    },
  },
  MODEL_OPTIONS,
)

const sanitizeUser = (_, ret) => {
  sanitizeDoc(_, ret)
  delete ret.password
  return ret
}

userSchema.set('toJSON', { transform: sanitizeUser })
userSchema.set('toObject', { transform: sanitizeUser })

userSchema.pre('save', async function () {
  if (this.isModified('password') && this.password) {
    const salt = await bcrypt.genSalt(12)
    this.password = await bcrypt.hash(this.password, salt)
    if (!this.isNew) {
      this.passwordChangedAt = new Date(Date.now() - 1000)
    }
  }

  if (this.isModified('status')) {
    if (this.status === 'banned') {
      if (!this.bannedAt) this.bannedAt = new Date()
      if (!this.banReason) this.banReason = 'Banned by academy policy'
    } else if (this.status === 'active') {
      this.banReason = null
      this.bannedAt = null
      this.bannedBy = null
    }
  }
})

userSchema.methods.comparePassword = async function (candidatePassword) {
  if (!this.password || !candidatePassword) return false
  return await bcrypt.compare(candidatePassword, this.password)
}

userSchema.methods.changedPasswordAfter = function (jwtTimestamp) {
  if (!this.passwordChangedAt || !jwtTimestamp) return false
  return jwtTimestamp < Math.floor(this.passwordChangedAt.getTime() / 1000)
}

userSchema.methods.isAccessAllowed = function () {
  return this.status === 'active'
}

userSchema.methods.hasActiveSubscription = function () {
  if (this.role !== 'student') return true
  const sub = this.studentInfo?.subscription
  if (!sub?.isSubscribed) return false
  if (sub.expiresAt && new Date(sub.expiresAt) < new Date()) return false
  return Number(sub.creditsBalance ?? 0) > 0
}

userSchema.index({ phone: 1 }, { sparse: true })
userSchema.index({ role: 1, status: 1 })
userSchema.index({ status: 1, bannedAt: -1 })
userSchema.index({ timezone: 1, status: 1 })
userSchema.index({ 'studentInfo.guardianId': 1 }, { sparse: true })
userSchema.index({ 'guardianInfo.childrenIds': 1 }, { sparse: true })
userSchema.index({
  'studentInfo.subscription.isSubscribed': 1,
  'studentInfo.subscription.expiresAt': 1,
})

export const User = mongoose.models.User || mongoose.model('User', userSchema)
