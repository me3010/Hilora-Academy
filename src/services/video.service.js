import mongoose from 'mongoose'
import { HTTP_STATUS } from '../config/constants.js'
import { ClassSession } from '../models/classSession.model.js'
import {
  moderationBanQueue,
  subscriptionSyncQueue,
} from '../queues/files.queue.js'
import { AppError } from './appError.js'
import logger from './logger.js'
import { removeLiveKitParticipant } from './livekitRoom.service.js'

export { startSessionTimerAndMonitor } from './session.service.js'

const isParticipantInClass = (classSession, userId) => {
  if (!classSession || !userId) return false

  if (String(classSession.teacherId) === String(userId)) {
    return true
  }

  return (classSession.studentIds || []).some(
    (id) => String(id) === String(userId),
  )
}

export const kickParticipantForViolation = async ({
  classId,
  userId,
  source = 'live_audio_stt',
  detectedContent = '',
  autoBanAccount = true,
}) => {
  if (!mongoose.isValidObjectId(classId) || !mongoose.isValidObjectId(userId)) {
    throw new AppError(
      'Valid class and participant IDs are required.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const allowedSources = [
    'chat_text',
    'chat_media',
    'live_audio_stt',
    'camera_monitor',
  ]

  if (!allowedSources.includes(source)) {
    throw new AppError('Invalid moderation source.', HTTP_STATUS.BAD_REQUEST)
  }

  const classSession = await ClassSession.findById(classId)
    .select(
      '_id classCode teacherId studentIds status livekitRoomName moderationBannedUserIds',
    )
    .lean()
    .exec()

  if (!classSession) {
    throw new AppError('Class session not found.', HTTP_STATUS.NOT_FOUND)
  }

  if (
    !['live', 'scheduled'].includes(classSession.status) ||
    !classSession.livekitRoomName
  ) {
    throw new AppError(
      'The class does not have an active LiveKit room.',
      HTTP_STATUS.CONFLICT,
    )
  }

  if (!isParticipantInClass(classSession, userId)) {
    throw new AppError(
      'User is not assigned to this class session.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  await ClassSession.updateOne(
    { _id: classId },
    { $addToSet: { moderationBannedUserIds: userId } },
  ).exec()

   
  let removedFromRoom = false
  try {
    await removeLiveKitParticipant({ classSession, userId })
    removedFromRoom = true
  } catch (error) {
    logger.error({
      message:
        'LiveKit participant removal failed after class ban was persisted.',
      classId: String(classId),
      userId: String(userId),
      error: error?.message || error,
    })
  }

  const cleanContent =
    typeof detectedContent === 'string'
      ? detectedContent.trim().slice(0, 3000)
      : ''

  await moderationBanQueue.add(
    'enforce-session-violation',
    {
      userId: String(userId),
      classId: String(classId),
      conversationId: null,
      source,
      content: cleanContent,
      autoBanAccount: Boolean(autoBanAccount),
      removeFromAllConversations: Boolean(autoBanAccount),
    },
    {
      jobId: `session-mod-${classId}-${userId}-${source}-${Date.now()}`,
      attempts: 5,
      backoff: {
        type: 'exponential',
        delay: 2000,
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

  logger.warn({
    message: 'Participant removed from LiveKit room.',
    classId: String(classId),
    userId: String(userId),
    source,
  })

  return {
    classId: String(classId),
    userId: String(userId),
    roomName: classSession.livekitRoomName,
    kicked: removedFromRoom,
    kickRequested: true,
    banQueued: true,
    accountBanRequested: Boolean(autoBanAccount),
  }
}

export const syncClassRecordingToParticipants = async ({
  classId,
  recordingUrl,
  enqueueSyncJob = false,
}) => {
  if (!mongoose.isValidObjectId(classId)) {
    throw new AppError('Invalid class session ID.', HTTP_STATUS.BAD_REQUEST)
  }

  if (typeof recordingUrl !== 'string' || !recordingUrl.trim()) {
    throw new AppError(
      'A valid recording URL is required.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  let parsedUrl

  try {
    parsedUrl = new URL(recordingUrl)
  } catch {
    throw new AppError('Invalid recording URL.', HTTP_STATUS.BAD_REQUEST)
  }

  if (
    parsedUrl.protocol !== 'https:' ||
    parsedUrl.username ||
    parsedUrl.password
  ) {
    throw new AppError(
      'Recording URL must use secure HTTPS.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const updatedSession = await ClassSession.findByIdAndUpdate(
    classId,
    {
      $set: {
        recordingUrl: parsedUrl.toString(),
        recordingStatus: 'available',
      },
    },
    {
      new: true,
      runValidators: true,
    },
  )
    .select('_id classCode teacherId studentIds recordingUrl recordingStatus')
    .lean()
    .exec()

  if (!updatedSession) {
    throw new AppError('Class session not found.', HTTP_STATUS.NOT_FOUND)
  }

  if (enqueueSyncJob) {
    await subscriptionSyncQueue.add(
      'sync-class-recording',
      {
        taskType: 'recording_sync',
        payload: {
          classId: String(classId),
          recordingUrl: parsedUrl.toString(),
        },
      },
      {
        jobId: `recording-sync-${classId}-${Buffer.from(parsedUrl.toString()).toString('base64url').slice(0, 24)}`,
      },
    )
  }

  logger.info({
    message: 'Class recording linked to participants.',
    classId: String(updatedSession._id),
  })

  return {
    sessionId: updatedSession._id,
    recordingUrl: updatedSession.recordingUrl,
    recordingStatus: updatedSession.recordingStatus,
    accessibleBy: {
      teacherId: updatedSession.teacherId,
      studentIds: updatedSession.studentIds || [],
    },
  }
}
