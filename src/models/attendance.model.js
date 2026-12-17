import mongoose from 'mongoose'
import { MODEL_OPTIONS } from '../config/constants.js'

import { sanitizeDoc } from '../config/constants.js'

const attendanceSchema = new mongoose.Schema(
  {
    classId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ClassSession',
      required: [true, 'Class ID is required'],
    },
    studentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Student ID is required'],
    },
    teacherId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Teacher ID is required'],
    },
    attendanceSource: {
      type: String,
      enum: ['system_auto', 'zoom_report', 'manual_teacher', 'manual_admin'],
      default: 'system_auto',
    },
    studentConfirmed: {
      type: Boolean,
      default: false,
    },
    teacherConfirmed: {
      type: Boolean,
      default: false,
    },
    studentJoinedAt: {
      type: Date,
      default: null,
    },
    teacherJoinedAt: {
      type: Date,
      default: null,
    },
    studentLeftAt: {
      type: Date,
      default: null,
    },
    teacherLeftAt: {
      type: Date,
      default: null,
    },
    zoomDurationSec: {
      type: Number,
      min: 0,
      default: 0,
    },
    studentLateMinutes: {
      type: Number,
      min: 0,
      default: 0,
    },
    teacherLateMinutes: {
      type: Number,
      min: 0,
      default: 0,
    },
    lateParty: {
      type: String,
      enum: ['none', 'student', 'teacher', 'both'],
      default: 'none',
    },
    isLateOver15Min: {
      type: Boolean,
      default: false,
    },
    status: {
      type: String,
      enum: ['present', 'late', 'absent', 'excused'],
      default: 'absent',
    },
    uiColorCode: {
      type: String,
      enum: ['green', 'red', 'orange', 'yellow'],
      default: 'red',
    },
    deductedFromBalance: {
      type: Boolean,
      default: false,
    },
    adminNotifiedAfter15Min: {
      type: Boolean,
      default: false,
    },
    adminNotifiedOnEnd: {
      type: Boolean,
      default: false,
    },
    recordedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    editReason: {
      type: String,
      trim: true,
      maxlength: [400, 'Edit reason cannot exceed 400 characters'],
      default: null,
    },
  },
  MODEL_OPTIONS,
)

attendanceSchema.set('toJSON', { transform: sanitizeDoc })
attendanceSchema.set('toObject', { transform: sanitizeDoc })

attendanceSchema.index({ classId: 1, studentId: 1 }, { unique: true })
attendanceSchema.index({ studentId: 1, createdAt: -1 })
attendanceSchema.index({ teacherId: 1, createdAt: -1 })
attendanceSchema.index({ status: 1, adminNotifiedAfter15Min: 1 })

export const Attendance =
  mongoose.models.Attendance || mongoose.model('Attendance', attendanceSchema)
