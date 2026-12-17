import mongoose from 'mongoose'
import { Attendance } from '../models/attendance.model.js'
import { ClassSession } from '../models/classSession.model.js'
import { User } from '../models/user.model.js'
import { emailQueue } from '../queues/files.queue.js'
import {
  evaluateAttendanceState,
  LATE_THRESHOLD_MINUTES,
} from '../services/attendanceRules.js'
import logger from '../services/logger.js'
import { adjustStudentSessionCredits } from '../services/subscription.service.js'
import { createWorker } from './sync.worker.js'

const VALID_CHECK_TYPES = new Set(['evaluate', 'finalize', 'delay_15m'])

const escapeHtml = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (char) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[char],
  )

const enqueueDelay15mEmails = async ({ recipientIds, session, checkType }) => {
  const uniqueIds = [...new Set(recipientIds.map(String))].filter(
    mongoose.isValidObjectId,
  )

  if (!uniqueIds.length) return 0

  const users = await User.find({
    _id: { $in: uniqueIds },
    status: 'active',
    email: { $exists: true, $ne: null },
  })
    .select('_id email fullName')
    .lean()
    .exec()

  let queuedCount = 0

  for (const user of users) {
    const title = '15-Minute Session Check'
    const classCode = escapeHtml(session.classCode || session._id)

    const body = `Please confirm attendance for session ${classCode}.`

    const html = `
      <div style="font-family:Arial,sans-serif;line-height:1.6">
        <p>Hello ${escapeHtml(user.fullName || 'there')},</p>
        <p>${body}</p>
        <p>Check Type: <strong>${checkType}</strong></p>
        <p>HM Academy</p>
      </div>
    `

    try {
      await emailQueue.add(
        'session-15m-delay-alert',
        {
          to: user.email,
          subject: `HM Academy - ${title}`,
          title,
          body,
          html,
        },
        {
          jobId: `session-15m-${session._id}-${user._id}`,
          attempts: 5,
          backoff: {
            type: 'exponential',
            delay: 3000,
          },
          removeOnComplete: {
            age: 7 * 24 * 60 * 60,
            count: 10000,
          },
          removeOnFail: {
            age: 30 * 24 * 60 * 60,
            count: 10000,
          },
        },
      )

      queuedCount += 1
    } catch (error) {
      logger.error({
        message: 'Failed to queue attendance alert.',
        userId: String(user._id),
        classId: String(session._id),
        error: error?.message || error,
      })
    }
  }

  return queuedCount
}

const sessionMonitorWorker = createWorker(
  'session-monitor-queue',
  async (job) => {
    const {
      classId,
      scheduledStartAt,
      checkType = 'evaluate',
      monthlyAbsenceLimit = 2,
    } = job.data || {}

    if (
      !mongoose.isValidObjectId(classId) ||
      !VALID_CHECK_TYPES.has(checkType)
    ) {
      throw new Error('Invalid session monitor payload.')
    }

    if (
      !Number.isInteger(monthlyAbsenceLimit) ||
      monthlyAbsenceLimit < 0 ||
      monthlyAbsenceLimit > 31
    ) {
      throw new Error('Invalid monthly absence limit.')
    }

    const session = await ClassSession.findById(classId).exec()

    if (!session) {
      return {
        skipped: true,
        reason: 'session_not_found',
        classId,
      }
    }

    if (
      ['cancelled', 'no_show'].includes(session.status) ||
      (checkType !== 'finalize' && session.status === 'completed')
    ) {
      return {
        skipped: true,
        reason: 'session_not_active',
        classId,
      }
    }

    const startAt = scheduledStartAt
      ? new Date(scheduledStartAt)
      : session.startAt

    if (Number.isNaN(new Date(startAt).getTime())) {
      throw new Error('Invalid scheduled session start time.')
    }

    const studentIds = [...new Set((session.studentIds || []).map(String))]

    const now = new Date()
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)

    const attendanceResults = []

    for (const studentId of studentIds) {
      const attendance = await Attendance.findOne({
        classId: session._id,
        studentId,
      }).exec()

      const absencesUsedInCycle = await Attendance.countDocuments({
        studentId,
        status: 'absent',
        createdAt: {
          $gte: monthStart,
          $lt: new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 1),
        },
        classId: { $ne: session._id },
      }).exec()

      const studentJoinedAt = attendance?.studentJoinedAt || null

      const teacherJoinedAt =
        attendance?.teacherJoinedAt || session.teacherJoinedAt || null

      const teacherAttended = Boolean(
        attendance?.teacherConfirmed ||
          attendance?.teacherJoinedAt ||
          session.teacherJoinedAt,
      )

      const evaluation = evaluateAttendanceState({
        scheduledStartAt: startAt,
        studentJoinedAt,
        teacherJoinedAt,
        studentConfirmed: Boolean(
          attendance?.studentConfirmed || studentJoinedAt,
        ),
        teacherConfirmed: teacherAttended,
        isMakeup: Boolean(session.isMakeup),
        isAbsent: checkType === 'finalize' && !studentJoinedAt,
        lateThresholdMinutes: LATE_THRESHOLD_MINUTES,
        absencesUsedInCycle,
        monthlyAbsenceLimit,
      })

      let deductedFromBalance = Boolean(attendance?.deductedFromBalance)

      const shouldDeduct =
        checkType === 'finalize' &&
        teacherAttended &&
        evaluation.shouldDeductBalance &&
        !deductedFromBalance &&
        !session.isMakeup

      if (shouldDeduct) {
        try {
          const result = await adjustStudentSessionCredits({
            studentId,
            classSessionId: String(session._id),
            creditsDelta: -1,
            idempotencyKey: `absence-${session._id}-${studentId}`,
            reason: `Session ${session.classCode} absence deduction`,
          })

          deductedFromBalance = true

          logger.info({
            message: 'Attendance credit deduction confirmed.',
            classId: String(session._id),
            studentId,
            balanceAfter: result.balanceAfter,
            idempotentReplay: result.idempotentReplay,
          })
        } catch (error) {
          // Never mark the attendance as deducted if the ledger
          // transaction did not confirm the debit.
          logger.error({
            message: 'Attendance credit deduction failed.',
            classId: String(session._id),
            studentId,
            error: error?.message || error,
          })
        }
      }

      if (checkType === 'finalize') {
        await Attendance.findOneAndUpdate(
          {
            classId: session._id,
            studentId,
          },
          {
            $setOnInsert: {
              classId: session._id,
              studentId,
              teacherId: session.teacherId,
              attendanceSource: 'system_auto',
            },
            $set: {
              studentJoinedAt,
              teacherJoinedAt,
              teacherConfirmed: teacherAttended,
              status: evaluation.status,
              uiColorCode: evaluation.uiColorCode,
              studentLateMinutes: evaluation.lateMinutes,
              lateParty: evaluation.lateParty,
              isLateOver15Min: evaluation.isLateOver15Min,
              deductedFromBalance,
              adminNotifiedOnEnd: true,
            },
          },
          {
            upsert: true,
            new: true,
            setDefaultsOnInsert: true,
          },
        ).exec()
      }

      attendanceResults.push({
        studentId,
        teacherAttended,
        evaluation,
        deductedFromBalance,
      })
    }

    let queuedEmailsCount = 0

    if (checkType === 'delay_15m') {
      const recipients = [
        ...(session.teacherId ? [String(session.teacherId)] : []),
        ...studentIds,
      ]

      queuedEmailsCount = await enqueueDelay15mEmails({
        recipientIds: recipients,
        session,
        checkType,
      })
    }

    if (checkType === 'finalize') {
      session.actualEndedAt = new Date()
      session.status = 'completed'
      await session.save()
    }

    logger.info({
      message: 'Session attendance evaluation completed.',
      jobId: job.id,
      classId: String(session._id),
      checkType,
      studentsProcessed: attendanceResults.length,
      queuedEmailsCount,
    })

    return {
      classId: String(session._id),
      checkType,
      attendance: attendanceResults,
      queuedEmailsCount,
    }
  },
  {
    concurrency: 5,
  },
)

export default sessionMonitorWorker
