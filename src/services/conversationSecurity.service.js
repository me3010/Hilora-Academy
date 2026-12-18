import mongoose from 'mongoose'
import { HTTP_STATUS } from '../config/constants.js'
import { detectExternalContact } from '../middlewares/moderationGuard.middleware.js'

import { AppError } from './appError.js'
import { sendConversationMessage } from './conversation.service.js'
import { handleModerationViolation } from './moderation.service.js'

const validateVoiceRecord = (voiceRecord, duration) => {
  if (!voiceRecord) return

  if (typeof voiceRecord !== 'object' || Array.isArray(voiceRecord)) {
    throw new AppError('Invalid voice recording.', HTTP_STATUS.BAD_REQUEST)
  }

  const allowedKeys = ['url', 'storageKey', 'durationSec', 'mimeType']

  if (Object.keys(voiceRecord).some((key) => !allowedKeys.includes(key))) {
    throw new AppError(
      'Unexpected voice recording fields.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  if (voiceRecord.url) {
    let parsedUrl

    try {
      parsedUrl = new URL(voiceRecord.url)
    } catch {
      throw new AppError(
        'Invalid voice recording URL.',
        HTTP_STATUS.BAD_REQUEST,
      )
    }

    if (
      parsedUrl.protocol !== 'https:' ||
      parsedUrl.hostname !== 'res.cloudinary.com' ||
      parsedUrl.username ||
      parsedUrl.password
    ) {
      throw new AppError(
        'Voice recordings must use a trusted Cloudinary URL.',
        HTTP_STATUS.BAD_REQUEST,
      )
    }
  }

  if (
    duration !== undefined &&
    (!Number.isFinite(Number(duration)) ||
      Number(duration) < 0 ||
      Number(duration) > 3600)
  ) {
    throw new AppError(
      'Voice recording duration is invalid.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  if (
    voiceRecord.mimeType &&
    ![
      'audio/webm',
      'audio/mpeg',
      'audio/mp4',
      'audio/ogg',
      'audio/wav',
      'audio/aac',
    ].includes(voiceRecord.mimeType)
  ) {
    throw new AppError(
      'Unsupported voice recording format.',
      HTTP_STATUS.UNPROCESSABLE_ENTITY,
    )
  }
}

export const sendSecureConversationMessage = async (payload) => {
  const {
    conversationId,
    senderId,
    body = '',
    voiceTranscript = '',
    voiceRecord = null,
    voiceDurationSec = 0,
  } = payload || {}

  if (
    !mongoose.isValidObjectId(conversationId) ||
    !mongoose.isValidObjectId(senderId)
  ) {
    throw new AppError(
      'Invalid conversation or sender ID.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  if (typeof body !== 'string' || typeof voiceTranscript !== 'string') {
    throw new AppError(
      'Message body and transcript must be strings.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  if (body.length > 4000 || voiceTranscript.length > 10000) {
    throw new AppError(
      'Message content exceeds the allowed size.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  validateVoiceRecord(voiceRecord, voiceDurationSec)

  const content = [body.trim(), voiceTranscript.trim()]
    .filter(Boolean)
    .join(' ')

  const scan = detectExternalContact(content)

  if (scan.flagged) {
    await handleModerationViolation({
      userId: String(senderId),
      conversationId: String(conversationId),
      source: voiceTranscript.trim() ? 'live_audio_stt' : 'chat_text',
      content: content.slice(0, 3000),
      autoBanAccount: true,
      removeFromAllConversations: true,
    })

    throw new AppError(
      'Message blocked because external contact information is prohibited. Your account has been restricted.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  return sendConversationMessage(payload)
}
