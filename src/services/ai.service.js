import mongoose from 'mongoose'
import { HTTP_STATUS } from '../config/constants.js'
import { ClassSession } from '../models/index.js'
import { AppError } from './appError.js'
import { dispatchAiMediaHook } from './aiProvider.service.js'
import {
  processCameraFrame,
  processLiveAudioTranscript,
} from './liveMonitor.service.js'
import logger from './logger.js'

const validateObjectId = (id, label) => {
  if (!mongoose.isValidObjectId(id)) {
    throw new AppError(`Invalid ${label}.`, HTTP_STATUS.BAD_REQUEST)
  }
}

const resolveSession = async (classId) => {
  validateObjectId(classId, 'class session ID')

  const session = await ClassSession.findById(classId)
    .select('_id teacherId studentIds conversationId status aiMonitoring')
    .lean()
    .exec()

  if (!session) {
    throw new AppError('Class session not found.', HTTP_STATUS.NOT_FOUND)
  }

  if (['cancelled', 'completed', 'no_show'].includes(session.status)) {
    throw new AppError(
      'AI monitoring is unavailable for this session.',
      HTTP_STATUS.CONFLICT,
    )
  }

  return session
}

const assertSessionParticipant = (session, userId) => {
  validateObjectId(userId, 'user ID')

  const isTeacher = String(session.teacherId) === String(userId)

  const isStudent = (session.studentIds || []).some(
    (id) => String(id) === String(userId),
  )

  if (!isTeacher && !isStudent) {
    throw new AppError(
      'The target user is not assigned to this class.',
      HTTP_STATUS.FORBIDDEN,
    )
  }
}

export const bindAiToSession = async ({
  classId,
  audioStt = true,
  cameraOcr = true,
}) => {
  const session = await resolveSession(classId)

  const updatedSession = await ClassSession.findOneAndUpdate(
    {
      _id: session._id,
      status: { $nin: ['cancelled', 'completed', 'no_show'] },
    },
    {
      $set: {
        'aiMonitoring.enabled': true,
        'aiMonitoring.audioSttEnabled': Boolean(audioStt),
        'aiMonitoring.cameraOcrEnabled': Boolean(cameraOcr),
        'aiMonitoring.boundAt': new Date(),
      },
    },
    {
      new: true,
      runValidators: true,
    },
  )
    .select('_id livekitRoomName meetingRoomId aiMonitoring')
    .lean()
    .exec()

  if (!updatedSession) {
    throw new AppError(
      'Session changed before AI monitoring could be enabled.',
      HTTP_STATUS.CONFLICT,
    )
  }

  logger.info({
    message: 'AI monitoring enabled for class session.',
    classId: String(updatedSession._id),
  })

  return {
    classId: String(updatedSession._id),
    roomName:
      updatedSession.livekitRoomName || updatedSession.meetingRoomId || null,
    aiMonitoring: updatedSession.aiMonitoring,
  }
}

export const analyzeSessionMedia = async ({
  classId,
  userId,
  conversationId = null,
  transcript = '',
  extractedText = '',
  audioBase64 = null,
  imageBase64 = null,
  audioMimeType = 'audio/webm',
  imageMimeType = 'image/jpeg',
  trackType = null,
  trackSource = null,
  autoBanAccount = true,
}) => {
  if (!classId || !userId) {
    throw new AppError(
      'Class session ID and participant user ID are required.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const session = await resolveSession(classId)

  assertSessionParticipant(session, userId)

  if (!session.aiMonitoring?.enabled) {
    throw new AppError(
      'AI monitoring is not enabled for this session.',
      HTTP_STATUS.CONFLICT,
    )
  }

  if (
    conversationId &&
    (!session.conversationId ||
      String(session.conversationId) !== String(conversationId))
  ) {
    throw new AppError(
      'Conversation does not belong to this class session.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  const normalizedType = String(trackType || '').toUpperCase()

  const shouldRunAudio =
    normalizedType !== 'VIDEO' && session.aiMonitoring.audioSttEnabled !== false

  const shouldRunCamera =
    normalizedType !== 'AUDIO' &&
    session.aiMonitoring.cameraOcrEnabled !== false

  const resolvedTranscript = shouldRunAudio
    ? String(transcript || '').trim()
    : ''

  const resolvedExtractedText = shouldRunCamera
    ? String(extractedText || '').trim()
    : ''

  if (audioBase64 && !shouldRunAudio) {
    throw new AppError(
      'Audio monitoring is disabled for this session.',
      HTTP_STATUS.CONFLICT,
    )
  }

  if (imageBase64 && !shouldRunCamera) {
    throw new AppError(
      'Camera monitoring is disabled for this session.',
      HTTP_STATUS.CONFLICT,
    )
  }

   const providerResult = await dispatchAiMediaHook({
    classId: String(session._id),
    userId: String(userId),
    audioBase64: shouldRunAudio ? audioBase64 : null,
    imageBase64: shouldRunCamera ? imageBase64 : null,
    audioMimeType,
    imageMimeType,
    transcript: resolvedTranscript,
    extractedText: resolvedExtractedText,
  })

  const finalTranscript = shouldRunAudio
    ? String(providerResult.transcript || resolvedTranscript).trim()
    : ''

  const finalExtractedText = shouldRunCamera
    ? String(providerResult.extractedText || resolvedExtractedText).trim()
    : ''

  const audioCheck =
    shouldRunAudio && finalTranscript
      ? await processLiveAudioTranscript({
          userId: String(userId),
          classId: String(session._id),
          conversationId,
          transcript: finalTranscript,
          autoBanAccount: Boolean(autoBanAccount),
        })
      : {
          flagged: false,
          transcript: '',
          matchedRules: [],
          violation: null,
        }

  const cameraCheck =
    shouldRunCamera && finalExtractedText
      ? await processCameraFrame({
          userId: String(userId),
          classId: String(session._id),
          conversationId,
          extractedText: finalExtractedText,
          autoBanAccount: Boolean(autoBanAccount),
        })
      : {
          flagged: false,
          extractedText: '',
          matchedRules: [],
          violation: null,
        }

  const flagsIncrement =
    Number(audioCheck.flagged) + Number(cameraCheck.flagged)

  await ClassSession.updateOne(
    {
      _id: session._id,
      status: { $nin: ['cancelled', 'completed', 'no_show'] },
    },
    {
      $set: {
        'aiMonitoring.lastAnalyzedAt': new Date(),
      },
      ...(flagsIncrement > 0
        ? {
            $inc: {
              'aiMonitoring.flagsCount': flagsIncrement,
            },
          }
        : {}),
    },
  ).exec()

  return {
    classId: String(session._id),
    userId: String(userId),
    trackType: trackType || null,
    trackSource: trackSource || null,
    flagged: flagsIncrement > 0,
    audioAnalysis: audioCheck,
    cameraAnalysis: cameraCheck,
    externalProviderCalled: Boolean(providerResult.externalProviderCalled),
  }
}
