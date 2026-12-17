import AsyncHandler from 'express-async-handler'
import { HTTP_STATUS } from '../config/constants.js'
import { ApiResponse } from '../services/apiResponse.service.js'
import { AppError } from '../services/appError.js'
import { analyzeSessionMedia, bindAiToSession } from '../services/ai.service.js'

const resolveUserId = (req) => {
  const id = req.user?._id || req.user?.userId
  return id ? String(id) : ''
}

const assertAdminOrSupervisor = (req) => {
  const userId = resolveUserId(req)
  const role = req.user?.role

  if (!userId) {
    throw new AppError('Authentication is required.', HTTP_STATUS.UNAUTHORIZED)
  }

  if (!['admin', 'supervisor'].includes(role)) {
    throw new AppError(
      'Only admins and supervisors can access AI monitoring.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  return userId
}

export const bindAi = AsyncHandler(async (req, res) => {
  assertAdminOrSupervisor(req)

  const { classId, audioStt = true, cameraOcr = true } = req.body

  if (!audioStt && !cameraOcr) {
    throw new AppError(
      'At least one monitoring option must be enabled.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const result = await bindAiToSession({
    classId,
    audioStt,
    cameraOcr,
  })

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('AI monitoring enabled.', result))
})

export const analyzeAi = AsyncHandler(async (req, res) => {
  assertAdminOrSupervisor(req)

  const {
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
  } = req.body

  if (!userId) {
    throw new AppError(
      'Target participant userId is required.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const result = await analyzeSessionMedia({
    classId,
    userId,
    conversationId,
    transcript,
    extractedText,
    audioBase64,
    imageBase64,
    audioMimeType,
    imageMimeType,
    trackType,
    trackSource,
    autoBanAccount,
  })

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('AI media analysis completed.', result))
})
