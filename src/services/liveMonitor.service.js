import mongoose from 'mongoose'
import { HTTP_STATUS } from '../config/constants.js'
import { detectExternalContact } from '../middlewares/moderationGuard.middleware.js'
import { AppError } from './appError.js'
import logger from './logger.js'
import { handleModerationViolation } from './moderation.service.js'
import { kickParticipantForViolation } from './video.service.js'

const resolveTextSafely = async ({
  directText,
  extractorFn,
  payload,
  stageName,
}) => {
  const direct = typeof directText === 'string' ? directText.trim() : ''

  if (direct) return direct

  if (typeof extractorFn === 'function' && payload) {
    try {
      const extracted = await extractorFn(payload)

      return typeof extracted === 'string'
        ? extracted.trim()
        : String(extracted || '').trim()
    } catch (error) {
      logger.error({
        message: `Extraction failed: ${stageName}`,
        error: error?.message || error,
      })

      throw new AppError(
        `${stageName} service failed.`,
        HTTP_STATUS.BAD_GATEWAY,
      )
    }
  }

  return ''
}

const evaluateAndEnforceContent = async ({
  content,
  userId,
  classId = null,
  conversationId = null,
  source,
  autoBanAccount = true,
  removeFromAllConversations = true,
  bannedBy = null,
}) => {
  const scan = detectExternalContact(content)

  if (!scan.flagged) {
    return {
      flagged: false,
      matchedRules: [],
      violation: null,
    }
  }

  if (!mongoose.isValidObjectId(userId)) {
    throw new AppError(
      'A valid participant ID is required for moderation.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  let violation

  if (classId) {
      
    violation = await kickParticipantForViolation({
      classId: String(classId),
      userId: String(userId),
      source,
      detectedContent: content,
      autoBanAccount,
    })
  } else {
    violation = await handleModerationViolation({
      userId: String(userId),
      conversationId,
      source,
      content: content.slice(0, 3000),
      autoBanAccount,
      removeFromAllConversations,
      bannedBy,
    })
  }

  logger.warn({
    message: 'Moderation violation enforced.',
    userId: String(userId),
    classId: classId ? String(classId) : null,
    conversationId: conversationId ? String(conversationId) : null,
    source,
    matchedRules: scan.matchedRules,
  })

  return {
    flagged: true,
    matchedRules: scan.matchedRules,
    violation,
  }
}

export const processLiveAudioTranscript = async ({
  userId,
  classId = null,
  conversationId = null,
  transcript = '',
  audioPayload = null,
  transcribeAudioFn = null,
  autoBanAccount = true,
  removeFromAllConversations = true,
  bannedBy = null,
}) => {
  const finalTranscript = await resolveTextSafely({
    directText: transcript,
    extractorFn: transcribeAudioFn,
    payload: audioPayload,
    stageName: 'Live audio transcription',
  })

  if (!finalTranscript) {
    return {
      flagged: false,
      transcript: '',
      matchedRules: [],
      violation: null,
    }
  }

  const result = await evaluateAndEnforceContent({
    content: finalTranscript,
    userId,
    classId,
    conversationId,
    source: 'live_audio_stt',
    autoBanAccount,
    removeFromAllConversations,
    bannedBy,
  })

  return {
    flagged: result.flagged,
    transcript: finalTranscript,
    matchedRules: result.matchedRules,
    violation: result.violation,
  }
}

export const processCameraFrame = async ({
  userId,
  classId = null,
  conversationId = null,
  imagePayload = null,
  extractedText = '',
  extractTextFromImageFn = null,
  autoBanAccount = true,
  removeFromAllConversations = true,
  bannedBy = null,
}) => {
  const textFromCamera = await resolveTextSafely({
    directText: extractedText,
    extractorFn: extractTextFromImageFn,
    payload: imagePayload,
    stageName: 'Camera OCR extraction',
  })

  if (!textFromCamera) {
    return {
      flagged: false,
      extractedText: '',
      matchedRules: [],
      violation: null,
    }
  }

  const result = await evaluateAndEnforceContent({
    content: textFromCamera,
    userId,
    classId,
    conversationId,
    source: 'camera_monitor',
    autoBanAccount,
    removeFromAllConversations,
    bannedBy,
  })

  return {
    flagged: result.flagged,
    extractedText: textFromCamera,
    matchedRules: result.matchedRules,
    violation: result.violation,
  }
}
