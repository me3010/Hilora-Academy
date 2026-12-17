import Joi from 'joi'
import objectIdSchema from './id.schema.js'

const VALID_DAYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
]

const recurringSlotSchema = Joi.object({
  day: Joi.string()
    .valid(...VALID_DAYS)
    .lowercase()
    .required(),
  startTimeUtc: Joi.string()
    .trim()
    .pattern(/^([01]\d|2[0-3]):[0-5]\d$/)
    .required(),
  durationMinutes: Joi.number().integer().min(15).max(360).default(60),
}).unknown(false)

export const listGroupsQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).default(20),
  lastId: objectIdSchema.optional(),
  search: Joi.string().trim().max(50).optional(),
  courseId: objectIdSchema.optional(),
  teacherId: objectIdSchema.optional(),
  groupType: Joi.string().valid('private', 'group').optional(),
  status: Joi.string().valid('active', 'archived').optional(),
}).unknown(false)

export const createGroupSchema = Joi.object({
  name: Joi.string().trim().min(2).max(160).required(),
  groupType: Joi.string().valid('private', 'group').required(),
  courseId: objectIdSchema.required(),
  gradeLevel: Joi.string().trim().max(100).allow('').default(''),
  teacherId: objectIdSchema.required(),
  studentIds: Joi.array().items(objectIdSchema).default([]),
  addStudentIds: Joi.array().items(objectIdSchema).default([]),
  removeStudentIds: Joi.array().items(objectIdSchema).default([]),
  parentIds: Joi.array().items(objectIdSchema).default([]),
  extraParticipantIds: Joi.array().items(objectIdSchema).default([]),
  removeParticipantIds: Joi.array().items(objectIdSchema).default([]),
  recurringSchedule: Joi.array().items(recurringSlotSchema).default([]),
  daysPerWeek: Joi.number().integer().min(0).max(7).optional(),
  conversationId: objectIdSchema.allow(null).optional(),
  status: Joi.string().valid('active', 'archived').optional(),
}).unknown(false)

export const listSessionsQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).default(20),
  lastId: objectIdSchema.optional(),
  search: Joi.string().trim().max(50).optional(),
  courseId: objectIdSchema.optional(),
  groupId: objectIdSchema.optional(),
  teacherId: objectIdSchema.optional(),
  classType: Joi.string().valid('private', 'group').optional(),
  status: Joi.string()
    .valid('scheduled', 'live', 'completed', 'cancelled', 'no_show')
    .optional(),
}).unknown(false)

export const createSessionSchema = Joi.object({
  classCode: Joi.string().trim().max(40).allow(null, '').optional(),
  classType: Joi.string()
    .valid('private', 'group', 'trial', 'makeup')
    .required(),
  courseId: objectIdSchema.required(),
  groupId: objectIdSchema.allow(null).optional(),
  conversationId: objectIdSchema.allow(null).optional(),
  teacherId: objectIdSchema.required(),
  studentIds: Joi.array().items(objectIdSchema).default([]),
  addStudentIds: Joi.array().items(objectIdSchema).default([]),
  removeStudentIds: Joi.array().items(objectIdSchema).default([]),
  extraParticipantIds: Joi.array().items(objectIdSchema).default([]),
  startAt: Joi.date().iso().required(),
  endAt: Joi.date().iso().optional(),
  durationMinutes: Joi.number().integer().min(15).max(360).optional(),
  isMakeup: Joi.boolean().optional(),
  originalClassId: objectIdSchema.allow(null).optional(),
  externalJoinUrl: Joi.string().uri().allow(null, '').optional(),
  embedEnabled: Joi.boolean().optional(),
  lessonTopic: Joi.string().trim().max(240).allow('').optional(),
  notes: Joi.string().trim().max(1000).allow('').optional(),
  status: Joi.string()
    .valid('scheduled', 'live', 'completed', 'cancelled', 'postponed')
    .optional(),
}).unknown(false)

export const recordAttendanceSchema = Joi.object({
  classId: objectIdSchema.required(),
  studentId: objectIdSchema.required(),
  attendanceSource: Joi.string()
    .valid('system_auto', 'zoom_report', 'manual_teacher', 'manual_admin')
    .default('manual_admin'),
  status: Joi.string()
    .valid('present', 'late', 'absent', 'excused', 'pending')
    .optional(),
  studentConfirmed: Joi.boolean().optional(),
  teacherConfirmed: Joi.boolean().optional(),
  studentJoinedAt: Joi.date().iso().allow(null).optional(),
  teacherJoinedAt: Joi.date().iso().allow(null).optional(),
  studentLeftAt: Joi.date().iso().allow(null).optional(),
  teacherLeftAt: Joi.date().iso().allow(null).optional(),
  zoomDurationSec: Joi.number().integer().min(0).optional(),
  isAbsent: Joi.boolean().optional(),
  monthlyAbsenceLimit: Joi.number().integer().min(0).max(31).default(2),
  editReason: Joi.string().trim().max(400).allow(null, '').optional(),
}).unknown(false)

export const runAttendanceMonitorSchema = Joi.object({
  timezone: Joi.string().trim().default('Africa/Cairo'),
  monthlyAbsenceLimit: Joi.number().integer().min(0).max(31).default(2),
}).unknown(false)
