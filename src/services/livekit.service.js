import crypto from 'node:crypto'
import jwt from 'jsonwebtoken'

import mongoose from 'mongoose'
import { HTTP_STATUS } from '../config/constants.js'
import environment from '../config/environment.js'
import { Attendance, ClassSession, User } from '../models/index.js'

import { sessionMonitorQueue } from '../queues/files.queue.js'
import { AppError } from './appError.js'
import {
  evaluateAttendanceState,
  LATE_THRESHOLD_MINUTES,
} from './attendanceRules.js'
import logger from './logger.js'
import { syncClassRecordingToParticipants } from './video.service.js'

export {
  buildLiveKitRoomName,
  createLiveKitParticipantToken,
  provisionLiveKitRoomForSession,
  removeLiveKitParticipant,
  startSessionRecordingEgress,
  stopSessionRecordingEgress,
} from './livekitRoom.service.js'

import { removeLiveKitParticipant } from './livekitRoom.service.js'
import { startSessionTimerAndMonitor } from './session.service.js'

export const verifyAndParseLiveKitWebhook = async ({
  rawBody,
  authorizationHeader,
}) => {
  const webhookSecret = environment.livekit.webhookSecret
  if (!webhookSecret) {
    throw new AppError(
      'LiveKit webhook secret is not configured.',
      HTTP_STATUS.INTERNAL_ERROR,
    )
  }

  if (!authorizationHeader) {
    throw new AppError(
      'Missing Authorization header on LiveKit webhook.',
      HTTP_STATUS.UNAUTHORIZED,
    )
  }

  const bodyString = Buffer.isBuffer(rawBody)
    ? rawBody.toString('utf8')
    : typeof rawBody === 'string'
      ? rawBody
      : JSON.stringify(rawBody || {})

  try {
    const token = authorizationHeader.replace(/^Bearer\s+/i, '').trim()
    const claims = jwt.verify(token, webhookSecret, {
      algorithms: ['HS256'],
      ...(environment.livekit.apiKey
        ? { issuer: environment.livekit.apiKey }
        : {}),
    })
    const bodyHash = crypto
      .createHash('sha256')
      .update(bodyString)
      .digest('hex')
    const expected = Buffer.from(String(claims.sha256 || ''), 'hex')
    const actual = Buffer.from(bodyHash, 'hex')
    if (
      expected.length !== actual.length ||
      !crypto.timingSafeEqual(expected, actual)
    ) {
      throw new Error('Webhook body hash mismatch')
    }
    return JSON.parse(bodyString)
  } catch (verificationError) {
    throw new AppError(
      'Invalid LiveKit webhook signature or token.',
      HTTP_STATUS.UNAUTHORIZED,
      { cause: verificationError },
    )
  }
}

const findSessionByLiveKitEvent = async (event) => {
  const roomName = event?.room?.name
  const metadataClassId = (() => {
    try {
      const meta = event?.room?.metadata
        ? JSON.parse(event.room.metadata)
        : null
      return meta?.classId || null
    } catch {
      return null
    }
  })()

  if (metadataClassId) {
    const byId = await ClassSession.findById(metadataClassId).exec()
    if (byId) return byId
  }

  if (roomName) {
    return ClassSession.findOne({
      $or: [{ livekitRoomName: roomName }, { meetingRoomId: roomName }],
    }).exec()
  }

  return null
}

const extractParticipantUserId = (event) => {
  const identity = event?.participant?.identity
  if (identity) return String(identity)
  try {
    const meta = event?.participant?.metadata
      ? JSON.parse(event.participant.metadata)
      : null
    if (meta?.userId) return String(meta.userId)
  } catch {}
  return null
}

export const handleLiveKitWebhookEvent = async (event) => {
  const eventName = event?.event
  const session = await findSessionByLiveKitEvent(event)

  logger.info({
    message: 'Received LiveKit webhook event',
    event: eventName,
    roomName: event?.room?.name || null,
    classId: session?._id ? String(session._id) : null,
  })

  if (!session) {
    return {
      handled: false,
      event: eventName,
      reason: 'matching_class_session_not_found',
    }
  }

  if (eventName === 'room_started') {
    if (!session.actualStartedAt) {
      const started = await startSessionTimerAndMonitor(session)
      return {
        handled: true,
        event: eventName,
        classId: String(session._id),
        status: started.classSession.status,
        timer: started.timer,
      }
    }

    if (session.status === 'scheduled') {
      session.status = 'live'
      await session.save()
    }

    return {
      handled: true,
      event: eventName,
      classId: String(session._id),
      status: session.status,
      timerAlreadyStarted: true,
    }
  }

  if (eventName === 'room_finished') {
    session.actualEndedAt = session.actualEndedAt || new Date()
    if (session.status !== 'cancelled') {
      session.status = 'completed'
    }
    if (session.recordingStatus === 'recording') {
      session.recordingStatus = 'processing'
    }
    await session.save()

    if (session.status !== 'cancelled') {
      const finalizeJobId = `monitor-${session._id}-finalize`
      const existingJob = await sessionMonitorQueue.getJob(finalizeJobId)

      let shouldCreateFinalizer = !existingJob

      if (existingJob) {
        const state = await existingJob.getState()
        if (state === 'delayed') {
          await existingJob.changeDelay(0)
        } else if (state === 'failed') {
          await existingJob.remove()
          shouldCreateFinalizer = true
        }
      }

      if (shouldCreateFinalizer) {
        await sessionMonitorQueue.add(
          'session_finalize',
          {
            classId: String(session._id),
            scheduledStartAt: session.startAt,
            durationMinutes: session.durationMinutes,
            isMakeup: Boolean(session.isMakeup),
            checkType: 'finalize',
          },
          {
            jobId: finalizeJobId,
            attempts: 5,
            backoff: { type: 'exponential', delay: 5000 },
            removeOnComplete: { age: 7 * 24 * 60 * 60, count: 10000 },
            removeOnFail: { age: 30 * 24 * 60 * 60, count: 10000 },
          },
        )
      }
    }

    return {
      handled: true,
      event: eventName,
      classId: String(session._id),
      status: session.status,
      attendanceFinalizationQueued: session.status !== 'cancelled',
    }
  }

  if (eventName === 'participant_joined') {
    const participantUserId = extractParticipantUserId(event)

    if (
      participantUserId &&
      (session.moderationBannedUserIds || []).some(
        (id) => String(id) === String(participantUserId),
      )
    ) {
      await removeLiveKitParticipant({
        classSession: session,
        userId: participantUserId,
      })

      return {
        handled: true,
        event: eventName,
        classId: String(session._id),
        participantUserId,
        rejected: true,
        reason: 'class_moderation_ban',
      }
    }

    const joinedAt = new Date()
    const isTeacher = String(session.teacherId) === String(participantUserId)
    const isStudent = (session.studentIds || []).some(
      (id) => String(id) === String(participantUserId),
    )
    const isActiveStaff =
      participantUserId && mongoose.isValidObjectId(participantUserId)
        ? Boolean(
            await User.exists({
              _id: participantUserId,
              role: { $in: ['admin', 'supervisor'] },
              status: 'active',
            }),
          )
        : false

    if (participantUserId && !isTeacher && !isStudent && !isActiveStaff) {
      await removeLiveKitParticipant({
        classSession: session,
        userId: participantUserId,
      })
      return {
        handled: true,
        event: eventName,
        classId: String(session._id),
        participantUserId,
        rejected: true,
        reason: 'participant_not_assigned_to_session',
      }
    }

    if (isTeacher && !session.teacherJoinedAt) {
      session.teacherJoinedAt = joinedAt
      if (session.status === 'scheduled') session.status = 'live'
      await session.save()
    }

    if (isStudent && participantUserId) {
      const existing = await Attendance.findOne({
        classId: session._id,
        studentId: participantUserId,
      }).exec()

      const now = new Date()
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)
      const nextMonthStart = new Date(now.getFullYear(), now.getMonth() + 1, 1)

      const absencesUsedInCycle = await Attendance.countDocuments({
        studentId: participantUserId,
        status: 'absent',
        createdAt: { $gte: monthStart, $lt: nextMonthStart },
        classId: { $ne: session._id },
      }).exec()

      const studentJoinedAt = existing?.studentJoinedAt || joinedAt
      const teacherJoinedAt =
        existing?.teacherJoinedAt || session.teacherJoinedAt || null

      const evaluation = evaluateAttendanceState({
        scheduledStartAt: session.startAt,
        studentJoinedAt,
        teacherJoinedAt,
        studentConfirmed: true,
        teacherConfirmed: Boolean(teacherJoinedAt),
        isMakeup: Boolean(session.isMakeup),
        isAbsent: false,
        lateThresholdMinutes: LATE_THRESHOLD_MINUTES,
        absencesUsedInCycle,
      })

      await Attendance.findOneAndUpdate(
        { classId: session._id, studentId: participantUserId },
        {
          $setOnInsert: {
            classId: session._id,
            studentId: participantUserId,
            teacherId: session.teacherId,
            attendanceSource: 'system_auto',
            deductedFromBalance: false,
          },
          $set: {
            studentJoinedAt,
            studentConfirmed: true,
            studentLateMinutes: evaluation.lateMinutes,
            lateParty: evaluation.lateParty,
            isLateOver15Min: evaluation.isLateOver15Min,
            status: evaluation.status,
            uiColorCode: evaluation.uiColorCode,
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      ).exec()
    }

    return {
      handled: true,
      event: eventName,
      classId: String(session._id),
      participantUserId,
    }
  }

  if (eventName === 'participant_left') {
    const participantUserId = extractParticipantUserId(event)
    const leftAt = new Date()
    const isTeacher = String(session.teacherId) === String(participantUserId)
    const isStudent = (session.studentIds || []).some(
      (id) => String(id) === String(participantUserId),
    )

    if (isStudent && participantUserId) {
      await Attendance.findOneAndUpdate(
        {
          classId: session._id,
          studentId: participantUserId,
          studentLeftAt: null,
        },
        { $set: { studentLeftAt: leftAt } },
      ).exec()
    } else if (isTeacher) {
      await Attendance.updateMany(
        { classId: session._id, teacherLeftAt: null },
        { $set: { teacherLeftAt: leftAt } },
      ).exec()
    }

    return {
      handled: true,
      event: eventName,
      classId: String(session._id),
      participantUserId,
    }
  }

  if (eventName === 'track_published') {
    const participantUserId = extractParticipantUserId(event)
    const trackType = event?.track?.type || null
    const trackSource = event?.track?.source || null
    const monitoringEnabled = Boolean(session.aiMonitoring?.enabled)

    return {
      handled: true,
      event: eventName,
      classId: String(session._id),
      participantUserId,
      trackType,
      trackSource,
      aiMonitoringEnabled: monitoringEnabled,
      aiAnalysisStarted: monitoringEnabled,
      reason: monitoringEnabled
        ? 'Session AI monitoring is active; client/worker should stream chunks to /ai/stream/ingest.'
        : 'AI monitoring is not enabled for this session.',
    }
  }

  if (eventName === 'egress_started') {
    session.recordingStatus = 'recording'
    if (event?.egressInfo?.egressId) {
      session.recordingEgressId = event.egressInfo.egressId
    }
    await session.save()

    return {
      handled: true,
      event: eventName,
      classId: String(session._id),
      recordingStatus: session.recordingStatus,
      recordingEgressId: session.recordingEgressId,
    }
  }

  if (eventName === 'egress_failed') {
    session.recordingStatus = 'failed'
    await session.save()

    return {
      handled: true,
      event: eventName,
      classId: String(session._id),
      recordingStatus: session.recordingStatus,
    }
  }

  if (eventName === 'egress_ended') {
    const fileResult = event?.egressInfo?.fileResults?.[0]
    const fileLocation =
      fileResult?.location ||
      session.recordingStorage?.playbackUrl ||
      event?.egressInfo?.file?.filepath ||
      null

    session.recordingStatus = fileLocation ? 'available' : 'failed'
    if (fileLocation) {
      session.recordingUrl = fileLocation
      session.recordingStorage = {
        ...(session.recordingStorage || {}),
        playbackUrl: fileLocation,
      }
    }
    await session.save()

    if (fileLocation) {
      try {
        await syncClassRecordingToParticipants({
          classId: session._id,
          recordingUrl: fileLocation,
          enqueueSyncJob: false,
        })
      } catch (err) {
        logger.warn({
          message:
            'Failed to sync class recording to participants on egress_ended',
          classId: session._id,
          recordingUrl: fileLocation,
          error: err?.message || err,
        })
      }
    }
    return {
      handled: true,
      event: eventName,
      classId: String(session._id),
      recordingStatus: session.recordingStatus,
      recordingUrl: fileLocation,
    }
  }

  return {
    handled: true,
    event: eventName,
    classId: String(session._id),
    note: 'Event acknowledged without state mutation.',
  }
}
