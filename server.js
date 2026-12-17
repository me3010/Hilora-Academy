import crypto from 'node:crypto'
import dns from 'node:dns'
import http from 'node:http'
import mongoose from 'mongoose'

dns.setDefaultResultOrder('ipv4first')

import './src/models/index.js'

import environment from './src/config/environment.js'
import { connectDatabase, disconnectDatabase } from './src/db/db.js'
import redisClient, {
  connectRedis,
  disconnectRedis,
} from './src/redis/redis.client.js'
import logger from './src/services/logger.js'
import {
  closeSocketServer,
  initSocketServer,
} from './src/socket/socketServer.js'

let server = null
let workerInstances = []
let queueModule = null
let shuttingDown = false

const STARTUP_LOCK_KEY = 'hm:startup:schedule-jobs:lock'

const acquireStartupScheduleLock = async () => {
  const lockToken = crypto.randomUUID()

  const result = await redisClient.set(STARTUP_LOCK_KEY, lockToken, {
    NX: true,
    EX: 60,
  })

  return result === 'OK'
}

const scheduleRecurringJobsOnce = async (
  dailyScheduleQueue,
  attendanceScheduleQueue,
) => {
  const acquired = await acquireStartupScheduleLock()

  if (!acquired) {
    logger.info('Recurring jobs already scheduled by another instance.')
    return
  }

  try {
    await dailyScheduleQueue.add(
      'hourly-timezone-7am-check',
      {},
      {
        repeat: {
          every: 60 * 1000,
          key: 'hm-hourly-7am-timezone-check',
        },
        jobId: 'hm-hourly-7am-timezone-check',
      },
    )

    await attendanceScheduleQueue.add(
      'attendance-monitor-every-minute',
      {},
      {
        repeat: {
          every: 60 * 1000,
          key: 'hm-attendance-monitor-every-minute',
        },
        jobId: 'hm-attendance-monitor-every-minute',
      },
    )

    logger.info('Recurring jobs scheduled successfully.')
  } catch (error) {
    logger.error({
      message: 'Recurring job scheduling failed.',
      error: error?.message || error,
    })

    throw error
  }
}

const startWorkers = async () => {
  const modules = await Promise.all([
    import('./src/workers/classReminder.worker.js'),
    import('./src/workers/attendanceSchedule.worker.js'),
    import('./src/workers/dailySchedule.worker.js'),
    import('./src/workers/email.worker.js'),
    import('./src/workers/moderationBan.worker.js'),
    import('./src/workers/sessionMonitor.worker.js'),
    import('./src/workers/subscriptionSync.worker.js'),
  ])

  workerInstances = modules.map((module) => module.default).filter(Boolean)

  logger.info({
    message: 'Background workers initialized.',
    workersCount: workerInstances.length,
  })
}

const closeWorkers = async () => {
  const workers = [...workerInstances]
  workerInstances = []

  const results = await Promise.allSettled(
    workers.map((worker) => worker.close()),
  )

  for (const result of results) {
    if (result.status === 'rejected') {
      logger.error({
        message: 'Failed to close a background worker.',
        error: result.reason?.message || result.reason,
      })
    }
  }
}

const closeHttpServer = async () => {
  if (!server?.listening) return

  await new Promise((resolve, reject) => {
    server.close((error) => {
      if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') {
        return reject(error)
      }

      resolve()
    })
  })
}

const startServer = async () => {
  await connectDatabase()
  await connectRedis()

  if (!redisClient.isReady) {
    throw new Error('Redis is not ready.')
  }

  await Promise.all(Object.values(mongoose.models).map((model) => model.init()))

  logger.info({
    message: 'MongoDB indexes initialized.',
    modelsCount: Object.keys(mongoose.models).length,
  })

  const { default: app } = await import('./src/app.js')

  queueModule = await import('./src/queues/files.queue.js')

  await startWorkers()

  await scheduleRecurringJobsOnce(
    queueModule.dailyScheduleQueue,
    queueModule.attendanceScheduleQueue,
  )

  const httpServer = http.createServer(app)

  await initSocketServer(httpServer)

  const host = environment.host
  const port = environment.port

  server = await new Promise((resolve, reject) => {
    const instance = httpServer.listen(port, host)

    instance.once('listening', () => resolve(instance))
    instance.once('error', reject)
  })

  logger.info({
    message: 'HM Academy API and Socket.IO started.',
    host,
    port,
    environment: environment.nodeEnv,
  })
}

const shutdown = async (signal) => {
  if (shuttingDown) return

  shuttingDown = true

  logger.info({
    message: 'Graceful shutdown started.',
    signal,
  })

  const forceShutdown = setTimeout(() => {
    logger.fatal('Graceful shutdown timed out. Forcing exit.')
    process.exit(1)
  }, 20000)

  forceShutdown.unref()

  try {
    // Stop accepting new Socket.IO connections.
    await closeSocketServer()

    // Stop accepting new HTTP connections.
    await closeHttpServer()

    // Finish active jobs before disconnecting Redis.
    await closeWorkers()

    if (queueModule) {
      const { closeQueues } = await import('./src/queues/sync.queue.js')

      await closeQueues()
    }

    await disconnectDatabase()
    await disconnectRedis()

    clearTimeout(forceShutdown)

    logger.info({
      message: 'All application resources closed successfully.',
      signal,
    })

    process.exit(0)
  } catch (error) {
    logger.error({
      message: 'Graceful shutdown failed.',
      signal,
      error: error?.message || error,
    })

    process.exit(1)
  }
}

process.once('SIGINT', () => shutdown('SIGINT'))
process.once('SIGTERM', () => shutdown('SIGTERM'))
process.once('SIGUSR2', () => shutdown('SIGUSR2'))

startServer().catch(async (error) => {
  logger.fatal({
    message: 'Application startup failed.',
    error: error?.message || error,
  })

  try {
    await closeSocketServer()
    await closeWorkers()

    if (queueModule) {
      const { closeQueues } = await import('./src/queues/sync.queue.js')
      await closeQueues()
    }

    await disconnectDatabase()
    await disconnectRedis()
  } catch (shutdownError) {
    logger.error({
      message: 'Startup cleanup failed.',
      error: shutdownError?.message || shutdownError,
    })
  }

  process.exit(1)
})
