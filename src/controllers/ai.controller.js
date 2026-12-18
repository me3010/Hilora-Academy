import { Queue } from 'bullmq'
import AsyncHandler from 'express-async-handler'
import { HTTP_STATUS } from '../config/constants.js'
import environment from '../config/environment.js'
import { analyzeSessionMedia, bindAiToSession } from '../services/ai.service.js'
import { ApiResponse } from '../services/apiResponse.service.js'
import { AppError } from '../services/appError.js'

const liveAiMonitorQueue = new Queue('live-ai-monitor', {
  connection: { url: environment.redisUrl },
})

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

export const ingestLiveAiStream = AsyncHandler(async (req, res) => {
  assertAdminOrSupervisor(req)

  const { classId, userId } = req.body

  if (!classId || !userId) {
    throw new AppError(
      'Class session ID and participant user ID are required.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const job = await liveAiMonitorQueue.add('live-chunk', req.body, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2000 },
    removeOnComplete: 500,
    removeOnFail: 1000,
  })

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse('Live AI stream chunk queued.', {
      queued: true,
      jobId: String(job.id),
      classId: String(classId),
      userId: String(userId),
    }),
  )
})
