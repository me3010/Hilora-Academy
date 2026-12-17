import { Worker } from 'bullmq'
import { redisConnection } from '../redis/redis.client.js'
import logger from '../services/logger.js'

export const createWorker = (queueName, processorFn, customOptions = {}) => {
  const { concurrency, ...restOptions } = customOptions

  const worker = new Worker(queueName, processorFn, {
    connection: redisConnection,
    concurrency: concurrency || 5,
    ...restOptions,
  })

  worker.on('completed', (job) => {
    logger.info(`[Worker: ${queueName}] Job ${job.id} completed successfully.`)
  })

  worker.on('failed', (job, err) => {
    logger.error({
      message: `[Worker: ${queueName}] Job ${job?.id} failed`,
      error: err.message,
      stack: err.stack,
    })
  })

  worker.on('error', (err) => {
    logger.error({
      message: `[Worker: ${queueName}] Connection/Client error`,
      error: err.message,
    })
  })

  return worker
}
