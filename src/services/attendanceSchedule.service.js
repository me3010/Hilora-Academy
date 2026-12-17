import { Attendance } from '../models/attendance.model.js'
import { ClassSession } from '../models/classSession.model.js'
import { User } from '../models/user.model.js'
import { emailQueue } from '../queues/files.queue.js'
import {
  evaluateAttendanceState,
  LATE_THRESHOLD_MINUTES,
} from './attendanceRules.js'
import { formatDateInTimezone } from './dateTime.js'
import logger from './logger.js'
import { adjustStudentSessionCredits } from './subscription.service.js'

const getMonthBounds = (referenceDate) => {
  const monthStart = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    1,
    0,
    0,
    0,
    0,
  )
  const nextMonthStart = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth() + 1,
    1,
    0,
    0,
    0,
    0,
  )
  return { monthStart, nextMonthStart }
}

const enqueue15MinAttendanceEmails = async ({
  recipientIds,
  classSession,
  formattedTime,
  flaggedCount,
}) => {
  const uniqueIds = [...new Set((recipientIds || []).map((id) => String(id)))]
  if (uniqueIds.length === 0) return

  const users = await User.find({ _id: { $in: uniqueIds } })
    .select('_id email fullName')
    .lean()
    .exec()

  const title = '15-Minute Attendance Alert'
  const bodyText = `Session ${classSession.classCode} (${formattedTime}) passed the 15-minute mark with late or absent participants.`

  for (const user of users) {
    if (!user?.email) continue

    const greetingName = user.fullName || 'there'
    const html = `
			<div style="font-family: Arial, sans-serif; line-height: 1.6;">
				<p>Hello ${greetingName},</p>
				<p>${bodyText}</p>
				<p>Session ID: <strong>${String(classSession._id)}</strong><br/>Flagged participants: <strong>${flaggedCount}</strong></p>
				<p>HM Academy</p>
			</div>
		`

    await emailQueue
      .add(
        'session-15m-delay-alert',
        {
          to: user.email,
          subject: `HM Academy - ${title}`,
          title,
          body: bodyText,
          html,
        },
        {
          removeOnComplete: true,
          removeOnFail: 100,
        },
      )
      .catch((err) => {
        logger.warn({
          message: 'Failed to enqueue 15-minute attendance alert email',
          recipientEmail: user.email,
          error: err?.message || err,
        })
      })
  }
}

export const runAttendanceScheduleMonitor = async ({
  now = new Date(),
  timezone = 'Africa/Cairo',
  monthlyAbsenceLimit = 2,
} = {}) => {
  const currentDate = new Date(now)
  const currentMs = currentDate.getTime()
  const fifteenMinCutoff = new Date(currentMs - LATE_THRESHOLD_MINUTES * 60000)
  const { monthStart, nextMonthStart } = getMonthBounds(currentDate)

  const overdueSessions = await ClassSession.find({
    status: { $in: ['scheduled', 'live'] },
    startAt: { $lte: fifteenMinCutoff },
    reminderSent: { $ne: true },
  }).exec()

  for (const session of overdueSessions) {
    const studentIds = session.studentIds || []
    const attendances = await Attendance.find({ classId: session._id }).exec()
    const attendanceByUser = new Map(
      attendances.map((doc) => [String(doc.studentId), doc]),
    )

    const lateOrMissingUserIds = []

    for (const sid of studentIds) {
      const sidStr = String(sid)
      const existing = attendanceByUser.get(sidStr)

      const absencesUsedInCycle = await Attendance.countDocuments({
        studentId: sid,
        status: 'absent',
        createdAt: { $gte: monthStart, $lt: nextMonthStart },
        classId: { $ne: session._id },
      }).exec()

      const evaluated = evaluateAttendanceState({
        scheduledStartAt: session.startAt,
        studentJoinedAt: existing?.studentJoinedAt || null,
        teacherJoinedAt:
          existing?.teacherJoinedAt || session.teacherJoinedAt || null,
        studentConfirmed: Boolean(
          existing?.studentConfirmed || existing?.studentJoinedAt,
        ),
        teacherConfirmed: Boolean(
          existing?.teacherConfirmed ||
            existing?.teacherJoinedAt ||
            session.teacherJoinedAt,
        ),
        isMakeup: Boolean(session.isMakeup),
        isAbsent: !existing?.studentJoinedAt,
        lateThresholdMinutes: LATE_THRESHOLD_MINUTES,
        absencesUsedInCycle,
        monthlyAbsenceLimit,
      })

      const isAbsentNow = !existing?.studentJoinedAt
      const shouldFlag = isAbsentNow || evaluated.isLateOver15Min
      if (shouldFlag) {
        lateOrMissingUserIds.push(sid)
      }

      await Attendance.findOneAndUpdate(
        { classId: session._id, studentId: sid },
        {
          $setOnInsert: {
            classId: session._id,
            studentId: sid,
            teacherId: session.teacherId,
            attendanceSource: 'system_auto',
            deductedFromBalance: false,
          },
          $set: {
            status: isAbsentNow ? 'absent' : evaluated.status,
            studentLateMinutes: evaluated.lateMinutes,
            isLateOver15Min: evaluated.isLateOver15Min,
            lateParty: evaluated.lateParty,
            uiColorCode: isAbsentNow ? 'red' : evaluated.uiColorCode,
            adminNotifiedAfter15Min: true,
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      ).exec()
    }

    const recipients = [
      ...(session.teacherId ? [session.teacherId] : []),
      ...lateOrMissingUserIds,
    ]

    if (recipients.length > 0) {
      const formattedTime = formatDateInTimezone(
        session.startAt,
        timezone,
      ).label
      await enqueue15MinAttendanceEmails({
        recipientIds: recipients,
        classSession: session,
        formattedTime,
        flaggedCount: lateOrMissingUserIds.length,
      })
    }

    session.reminderSent = true
    await session.save()
  }

  const endedSessions = await ClassSession.find({
    status: { $in: ['scheduled', 'live'] },
    endAt: { $lte: currentDate },
  }).exec()

  for (const session of endedSessions) {
    const studentIds = session.studentIds || []
    const attendances = await Attendance.find({ classId: session._id }).exec()
    const attendanceByUser = new Map(
      attendances.map((doc) => [String(doc.studentId), doc]),
    )

    for (const sid of studentIds) {
      const sidStr = String(sid)
      const existing = attendanceByUser.get(sidStr)

      const absencesUsedInCycle = await Attendance.countDocuments({
        studentId: sid,
        status: 'absent',
        createdAt: { $gte: monthStart, $lt: nextMonthStart },
        classId: { $ne: session._id },
      }).exec()

      const evaluated = evaluateAttendanceState({
        scheduledStartAt: session.startAt,
        studentJoinedAt: existing?.studentJoinedAt || null,
        teacherJoinedAt:
          existing?.teacherJoinedAt || session.teacherJoinedAt || null,
        studentConfirmed: Boolean(
          existing?.studentConfirmed ?? existing?.studentJoinedAt,
        ),
        teacherConfirmed: Boolean(
          existing?.teacherConfirmed ||
            existing?.teacherJoinedAt ||
            session.teacherJoinedAt,
        ),
        isMakeup: Boolean(session.isMakeup),
        isAbsent: !existing?.studentJoinedAt,
        lateThresholdMinutes: LATE_THRESHOLD_MINUTES,
        absencesUsedInCycle,
        monthlyAbsenceLimit,
      })

      const teacherAttended = Boolean(
        existing?.teacherConfirmed ||
          existing?.teacherJoinedAt ||
          session.teacherJoinedAt,
      )

      const alreadyDeducted = Boolean(existing?.deductedFromBalance)
      const shouldDeductNow = Boolean(
        !alreadyDeducted && teacherAttended && evaluated.shouldDeductBalance,
      )

      let deductionConfirmed = alreadyDeducted

      if (shouldDeductNow) {
        try {
          await adjustStudentSessionCredits({
            studentId: sid,
            classSessionId: session._id,
            creditsDelta: -1,
            idempotencyKey: `absence-${session._id}-${sidStr}`,
            reason: `Session ${session.classCode} absence/balance deduction`,
          })
          deductionConfirmed = true
        } catch (error) {
          logger.error({
            message: 'Attendance credit deduction failed.',
            classId: String(session._id),
            studentId: sidStr,
            error: error?.message || error,
          })
        }
      }

      await Attendance.findOneAndUpdate(
        { classId: session._id, studentId: sid },
        {
          $setOnInsert: {
            classId: session._id,
            studentId: sid,
            teacherId: session.teacherId,
            attendanceSource: 'system_auto',
          },
          $set: {
            status: evaluated.status,
            studentLateMinutes: evaluated.lateMinutes,
            isLateOver15Min: evaluated.isLateOver15Min,
            lateParty: evaluated.lateParty,
            uiColorCode: evaluated.uiColorCode,
            deductedFromBalance: deductionConfirmed,
            adminNotifiedOnEnd: true,
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      ).exec()
    }

    session.status = 'completed'
    if (session.isMakeup) {
      session.uiColorCode = 'orange'
    }
    await session.save()

    logger.info({
      message: 'Completed session attendance evaluation',
      classId: session._id,
      classCode: session.classCode,
    })
  }

  return {
    overdueSessionsCount: overdueSessions.length,
    endedSessionsCount: endedSessions.length,
  }
}
