import Joi from 'joi'

import objectIdSchema from './id.schema.js'
import otpFieldSchema from './otp.schema.js'

///////////////////////////////////////

const passwordSchema = Joi.string()
  .pattern(
    /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@#$!%*?&])[A-Za-z\d@#$!%*?&]{8,64}$/,
  )
  .required()
  .messages({
    'string.pattern.base':
      'Password must be 8-64 characters and include uppercase, lowercase, number, and special character (@#$!%*?&)',
  })

export const emailPayloadSchema = Joi.object({
  to: Joi.string().email().required(),
  subject: Joi.string().required(),
  html: Joi.string().required(),
})
  .required()
  .unknown(false)

export const generateTokenSchema = Joi.object({
  userId: objectIdSchema,
  userRole: Joi.string().trim().required(),
  ip: Joi.string().trim().allow(null, ''),
  userAgent: Joi.string().trim().allow(null, ''),
}).unknown(false)

export const refreshTokenSchema = Joi.object({
  incomingRefreshToken: Joi.string().trim().required(),
  currentIp: Joi.string().trim().allow(null, ''),
  currentUserAgent: Joi.string().trim().allow(null, ''),
}).unknown(false)

///////////////////////////////////////

const timezoneSchema = Joi.string()
  .trim()
  .custom((value, helpers) => {
    try {
      Intl.DateTimeFormat(undefined, { timeZone: value })
      return value
    } catch {
      return helpers.error('any.invalid')
    }
  }, 'IANA timezone check')
  .messages({ 'any.invalid': 'Invalid IANA timezone' })

const studentInfoJoi = Joi.object({
  curriculum: Joi.string().trim().lowercase().default('general'),
  gradeLevel: Joi.string().trim().max(60).allow('').optional(),
  guardianId: objectIdSchema.allow(null).optional(),
  adminInternalNotes: Joi.string().trim().max(1000).allow('').optional(),
  teacherInternalNotes: Joi.string().trim().max(1000).allow('').optional(),
})

const availabilitySlotJoi = Joi.object({
  day: Joi.string()
    .valid(
      'saturday',
      'sunday',
      'monday',
      'tuesday',
      'wednesday',
      'thursday',
      'friday',
    )
    .lowercase()
    .required(),
  startTime: Joi.string()
    .trim()
    .pattern(/^([01]\d|2[0-3]):[0-5]\d$/)
    .required(),
  endTime: Joi.string()
    .trim()
    .pattern(/^([01]\d|2[0-3]):[0-5]\d$/)
    .required(),
})

const teacherInfoJoi = Joi.object({
  bio: Joi.string().trim().max(1000).allow('').optional(),
  hourlyRate: Joi.number().min(0).default(0),
  status: Joi.string().valid('active', 'inactive').default('active'),
  cvUrl: Joi.string().trim().uri().allow(null, '').optional(),
  specialties: Joi.array().items(Joi.string().trim()).default([]),
  supportedCurricula: Joi.array().items(Joi.string().trim()).default([]),
  availabilitySlots: Joi.array().items(availabilitySlotJoi).default([]),
})

const guardianInfoJoi = Joi.object({
  childrenIds: Joi.array().items(objectIdSchema).default([]),
  contactPreferences: Joi.object({
    emailAlerts: Joi.boolean().default(true),
    dailySchedule7am: Joi.boolean().default(true),
    attendanceAlerts: Joi.boolean().default(true),
  }).optional(),
})

///////////////////////////////////////

export const createUserSchema = Joi.object({
  fullName: Joi.string().trim().min(2).max(100).required(),
  email: Joi.string().email().trim().lowercase().required(),
  phone: Joi.string().trim().max(25).allow(null, '').optional(),
  password: passwordSchema.optional(),

  avatar: Joi.string().trim().uri().optional(),
  role: Joi.string()
    .valid('admin', 'supervisor', 'teacher', 'student', 'parent')
    .default('student'),
  status: Joi.string()
    .valid('pending_approval', 'active', 'suspended', 'banned')
    .default('pending_approval'),
  isVerified: Joi.boolean().default(false),
  country: Joi.string().trim().uppercase().min(2).max(15).default('EG'),
  timezone: timezoneSchema.default('Africa/Cairo'),
  studentInfo: studentInfoJoi.optional(),
  teacherInfo: teacherInfoJoi.optional(),
  guardianInfo: guardianInfoJoi.optional(),
  banReason: Joi.string().trim().max(500).allow(null, '').optional(),
  bannedBy: objectIdSchema.optional(),
}).unknown(false)

const userKeys = Object.keys(createUserSchema.describe().keys || {})
let updateUserBuilder = createUserSchema.keys({
  email: Joi.forbidden(),
  passwordHash: Joi.forbidden(),
})

userKeys.forEach((key) => {
  if (!['email', 'passwordHash', 'googleId'].includes(key)) {
    updateUserBuilder = updateUserBuilder.fork(key, (s) => s.optional())
  }
})

export const updateUserSchema = updateUserBuilder.min(1)

export const unbanUserSchema = Joi.object({
  reason: Joi.string().trim().max(300).optional(),
}).unknown(false)

////////////////////////////////////////////

export const verifyOtpSchema = Joi.object({
  email: createUserSchema.extract('email'),
  otp: otpFieldSchema,
}).unknown(false)

export const deleteSessionParamsSchema = Joi.object({
  sessionId: Joi.string().guid({ version: 'uuidv4' }).required(),
}).unknown(false)

export const forgotPasswordSchema = Joi.object({
  email: createUserSchema.extract('email'),
}).unknown(false)

export const verifyForgotPasswordOtpSchema = verifyOtpSchema
  .keys({
    newPassword: passwordSchema,
  })
  .unknown(false)

//////////////////////////////////////////////////////
export const loginSchema = Joi.object({
  email: createUserSchema.extract('email'),
  password: Joi.string().min(1).required(),
}).unknown(false)

export const registerSchema = Joi.object({
  fullName: createUserSchema.extract('fullName').optional(),
  email: createUserSchema.extract('email'),
  password: createUserSchema.extract('password'),
}).unknown(false)

export const createOtpSchema = verifyOtpSchema
  .keys({
    userData: registerSchema,
  })
  .unknown(false)
