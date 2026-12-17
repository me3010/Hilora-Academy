import { HTTP_STATUS } from '../config/constants.js'
import { sessionMonitorQueue } from '../queues/files.queue.js'
import { AppError } from './appError.js'
import { DEFAULT_SESSION_MINUTES } from './attendanceRules.js'
import logger from './logger.js'

export const createMeetingRoomDetails = () => {
  throw new AppError(
    'Fake meeting room generation is disabled. Use the LiveKit provisioning service.',
    HTTP_STATUS.SERVICE_UNAVAILABLE,
  )
}

export const startSessionTimerAndMonitor = async (classSession) => {
  if (!classSession?._id) {
    throw new AppError('Class session not found.', HTTP_STATUS.NOT_FOUND)
  }

  if (['cancelled', 'completed', 'no_show'].includes(classSession.status)) {
    throw new AppError(
      'This class session cannot be started.',
      HTTP_STATUS.CONFLICT,
    )
  }

  if (
    classSession.meetingProvider !== 'livekit' ||
    !classSession.livekitRoomName
  ) {
    throw new AppError(
      'A real LiveKit room must be provisioned before starting the class.',
      HTTP_STATUS.SERVICE_UNAVAILABLE,
    )
  }

  if (classSession.status === 'live' && classSession.actualStartedAt) {
    return {
      classSession,
      timer: {
        startedAt: classSession.actualStartedAt,
        endsAt: classSession.endAt,
        durationMinutes: classSession.durationMinutes,
        alreadyStarted: true,
      },
    }
  }

  const durationMinutes = Number(
    classSession.durationMinutes || DEFAULT_SESSION_MINUTES,
  )

  if (
    !Number.isInteger(durationMinutes) ||
    durationMinutes < 15 ||
    durationMinutes > 480
  ) {
    throw new AppError(
      'Invalid class session duration.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const actualStartedAt = new Date()

  const configuredEndAt = classSession.endAt
    ? new Date(classSession.endAt)
    : null

  const calculatedEndAt = new Date(
    actualStartedAt.getTime() + durationMinutes * 60 * 1000,
  )

  const timerEndsAt =
    configuredEndAt && configuredEndAt.getTime() > actualStartedAt.getTime()
      ? configuredEndAt
      : calculatedEndAt

  const finalizeJobId = `monitor-${classSession._id}-finalize`

  const previousJob = await sessionMonitorQueue.getJob(finalizeJobId)

  if (previousJob) {
    const state = await previousJob.getState()

    if (state === 'active') {
      throw new AppError(
        'Session finalization is already being processed.',
        HTTP_STATUS.CONFLICT,
      )
    }

    // A scheduled session already has a finalizer at its planned end time.
    // Replace that pending job with the actual-start-based timer.
    await previousJob.remove()
  }

  const job = await sessionMonitorQueue.add(
    'session_finalize',
    {
      classId: String(classSession._id),
      scheduledStartAt: classSession.startAt,
      durationMinutes,
      timerEndsAt: timerEndsAt.toISOString(),
      isMakeup: Boolean(classSession.isMakeup),
      checkType: 'finalize',
    },
    {
      jobId: finalizeJobId,
      delay: Math.max(timerEndsAt.getTime() - Date.now(), 1000),
      attempts: 5,
      backoff: {
        type: 'exponential',
        delay: 5000,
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

  try {
    classSession.status = 'live'
    classSession.actualStartedAt = actualStartedAt
    classSession.actualEndedAt = null

    // Do not claim that recording started.
    // Recording requires a confirmed LiveKit Egress job.
    await classSession.save()
  } catch (error) {
    await job.remove().catch(() => {})
    throw error
  }

  logger.info({
    message: 'LiveKit class session started with finalization job.',
    classId: String(classSession._id),
    roomName: classSession.livekitRoomName,
    actualStartedAt,
    timerEndsAt,
  })

  return {
    classSession,
    timer: {
      startedAt: actualStartedAt,
      endsAt: timerEndsAt,
      durationMinutes,
      alreadyStarted: false,
    },
  }
}
