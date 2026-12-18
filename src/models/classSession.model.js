import mongoose from 'mongoose'
import { MODEL_OPTIONS, sanitizeDoc } from '../config/constants.js'

const classSessionSchema = new mongoose.Schema(
  {
    classCode: {
      type: String,
      required: [true, 'Class code is required'],
      trim: true,
      uppercase: true,
      unique: true,
    },
    classType: {
      type: String,
      enum: ['private', 'group'],
      required: [true, 'Class type is required'],
    },
    courseId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Course',
      required: [true, 'Course ID is required'],
    },
    groupId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Group',
      default: null,
    },
    conversationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Conversation',
      default: null,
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
    startAt: {
      type: Date,
      required: [true, 'Start time (UTC) is required'],
    },
    endAt: {
      type: Date,
      required: [true, 'End time (UTC) is required'],
    },
    durationMinutes: {
      type: Number,
      default: 60,
      min: [15, 'Duration must be at least 15 minutes'],
    },
    actualStartedAt: { type: Date, default: null },
    actualEndedAt: { type: Date, default: null },
    teacherJoinedAt: { type: Date, default: null },
    meetingProvider: {
      type: String,
      enum: ['livekit', 'daily', 'agora', 'custom'],
      default: 'custom',
    },
    meetingRoomId: { type: String, trim: true, default: null },
    meetingJoinUrl: { type: String, trim: true, default: null },
    recordingStatus: {
      type: String,
      enum: [
        'none',
        'pending',
        'recording',
        'processing',
        'available',
        'failed',
      ],
      default: 'none',
    },
    recordingEgressId: { type: String, trim: true, default: null },
    recordingStorage: {
      provider: {
        type: String,
        enum: ['s3', 'r2', 'minio', 'none'],
        default: 'none',
      },
      bucket: { type: String, trim: true, default: null },
      objectKey: { type: String, trim: true, default: null },
      playbackUrl: { type: String, trim: true, default: null },
    },
    status: {
      type: String,
      enum: ['scheduled', 'live', 'completed', 'cancelled', 'no_show'],
      default: 'scheduled',
    },
    uiColorCode: {
      type: String,
      enum: ['green', 'red', 'orange', 'yellow'],
      default: 'green',
    },
    isMakeup: {
      type: Boolean,
      default: false,
    },
    originalClassId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ClassSession',
      default: null,
    },
    externalJoinUrl: {
      type: String,
      trim: true,
      default: null,
    },
    embedEnabled: {
      type: Boolean,
      default: true,
    },
    recordingUrl: {
      type: String,
      trim: true,
      default: null,
    },
    lessonTopic: {
      type: String,
      trim: true,
      maxlength: [200, 'Lesson topic cannot exceed 200 characters'],
      default: '',
    },
    notes: {
      type: String,
      trim: true,
      maxlength: [1000, 'Notes cannot exceed 1000 characters'],
      default: '',
    },
    reminderSent: {
      type: Boolean,
      default: false,
    },
    livekitRoomName: {
      type: String,
      trim: true,
      default: null,
    },
    aiMonitoring: {
      enabled: { type: Boolean, default: false },
      audioSttEnabled: { type: Boolean, default: true },
      cameraOcrEnabled: { type: Boolean, default: true },
      boundAt: { type: Date, default: null },
      lastAnalyzedAt: { type: Date, default: null },
      flagsCount: { type: Number, default: 0 },
    },
    moderationBannedUserIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
  },
  MODEL_OPTIONS,
)

classSessionSchema.set('toJSON', { transform: sanitizeDoc })
classSessionSchema.set('toObject', { transform: sanitizeDoc })

classSessionSchema.pre('save', function () {
  if (this.isMakeup && this.status === 'completed') {
    this.uiColorCode = 'orange'
  } else if (this.isMakeup && !this.isModified('uiColorCode')) {
    this.uiColorCode = 'yellow'
  }
})

classSessionSchema.index({ teacherId: 1, startAt: 1, endAt: 1 })
classSessionSchema.index({ studentIds: 1, startAt: 1 })
classSessionSchema.index({ status: 1, startAt: 1, reminderSent: 1 })

export const ClassSession =
  mongoose.models.ClassSession ||
  mongoose.model('ClassSession', classSessionSchema)
