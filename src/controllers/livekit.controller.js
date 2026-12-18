import AsyncHandler from 'express-async-handler'
import { HTTP_STATUS } from '../config/constants.js'
import { ClassSession } from '../models/index.js'
import { ApiResponse } from '../services/apiResponse.service.js'
import { AppError } from '../services/appError.js'
import {
  handleLiveKitWebhookEvent,
  verifyAndParseLiveKitWebhook,
} from '../services/livekit.service.js'
import {
  createLiveKitParticipantToken,
  provisionLiveKitRoomForSession,
  startSessionRecordingEgress,
  stopSessionRecordingEgress,
} from '../services/livekitRoom.service.js'

const resolveUserId = (req) => String(req.user?._id || req.user?.userId || '')

const normalizeTtlSeconds = (value) => {
  if (value === undefined || value === null || value === '') {
    return 3600
  }

  const parsed = Number(value)

  if (!Number.isInteger(parsed) || parsed < 60 || parsed > 3600) {
    throw new AppError(
      'ttlSeconds must be an integer between 60 and 3600.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  return parsed
}

export const provisionSessionRoom = AsyncHandler(async (req, res) => {
  const session = await ClassSession.findById(req.params.sessionId).exec()

  if (!session) {
    throw new AppError('Class session not found.', HTTP_STATUS.NOT_FOUND)
  }

  await provisionLiveKitRoomForSession(session)
  await session.save()

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse(
      'LiveKit room provisioned successfully. The session timer starts when the class is explicitly started.',
      {
        session,
      },
    ),
  )
})

export const issueSessionJoinToken = AsyncHandler(async (req, res) => {
  const userId = resolveUserId(req)
  const role = req.user?.role

  if (!userId) {
    throw new AppError('Authentication is required.', HTTP_STATUS.UNAUTHORIZED)
  }

  const session = await ClassSession.findById(req.params.sessionId).exec()

  if (!session) {
    throw new AppError('Class session not found.', HTTP_STATUS.NOT_FOUND)
  }

  if (['cancelled', 'completed', 'no_show'].includes(session.status)) {
    throw new AppError(
      'This class session is not available.',
      HTTP_STATUS.CONFLICT,
    )
  }

  const isTeacher = String(session.teacherId) === userId

  const isStudent = (session.studentIds || []).some(
    (id) => String(id) === userId,
  )

  const isStaff = ['admin', 'supervisor'].includes(role)

  if (!isTeacher && !isStudent && !isStaff) {
    throw new AppError(
      'You are not assigned to this class.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  if (
    (session.moderationBannedUserIds || []).some((id) => String(id) === userId)
  ) {
    throw new AppError(
      'Your access to this class session has been revoked.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  if ((isTeacher && role !== 'teacher') || (isStudent && role !== 'student')) {
    throw new AppError(
      'Account role does not match the class assignment.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  if (session.meetingProvider !== 'livekit' || !session.livekitRoomName) {
    await provisionLiveKitRoomForSession(session)
    await session.save()
  }

  const tokenData = await createLiveKitParticipantToken({
    classSession: session,
    userId,
    userName: req.user.fullName || userId,
    role,
    ttlSeconds: normalizeTtlSeconds(req.body?.ttlSeconds),
  })

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse('LiveKit participant token generated.', {
      classId: String(session._id),
      ...tokenData,
    }),
  )
})

export const startSessionRecording = AsyncHandler(async (req, res) => {
  const session = await ClassSession.findById(req.params.sessionId).exec()

  if (!session) {
    throw new AppError('Class session not found.', HTTP_STATUS.NOT_FOUND)
  }

  await startSessionRecordingEgress(session)
  await session.save()

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse('Class recording started.', {
      classId: String(session._id),
      recordingStatus: session.recordingStatus,
      recordingEgressId: session.recordingEgressId,
      recordingStorage: session.recordingStorage,
    }),
  )
})

export const stopSessionRecording = AsyncHandler(async (req, res) => {
  const session = await ClassSession.findById(req.params.sessionId).exec()

  if (!session) {
    throw new AppError('Class session not found.', HTTP_STATUS.NOT_FOUND)
  }

  await stopSessionRecordingEgress(session)
  await session.save()

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse('Class recording stop requested.', {
      classId: String(session._id),
      recordingStatus: session.recordingStatus,
      recordingEgressId: session.recordingEgressId,
    }),
  )
})

export const receiveLiveKitWebhook = AsyncHandler(async (req, res) => {
  const event = await verifyAndParseLiveKitWebhook({
    rawBody: req.rawBody,
    authorizationHeader: req.headers.authorization,
  })

  const result = await handleLiveKitWebhookEvent(event)

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('LiveKit webhook processed.', result))
})
