import { Queue } from 'bullmq'
import { redisConnection } from '../redis/redis.client.js'

const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: {
    type: 'exponential',
    delay: 2000,
  },
  removeOnComplete: {
    age: 24 * 60 * 60,
    count: 10000,
  },
  removeOnFail: {
    age: 7 * 24 * 60 * 60,
    count: 10000,
  },
}

const queues = new Set()

export const createQueue = (queueName, customOptions = {}) => {
  if (!queueName || typeof queueName !== 'string') {
    throw new Error('A valid queue name is required.')
  }

  const { defaultJobOptions = {}, ...queueOptions } = customOptions

  const queue = new Queue(queueName, {
    ...queueOptions,
    connection: redisConnection,
    defaultJobOptions: {
      ...DEFAULT_JOB_OPTIONS,
      ...defaultJobOptions,
    },
  })

  queues.add(queue)

  return queue
}

export const closeQueues = async () => {
  const activeQueues = [...queues]
  queues.clear()

  const results = await Promise.allSettled(
    activeQueues.map((queue) => queue.close()),
  )

  const failures = results.filter((result) => result.status === 'rejected')

  if (failures.length > 0) {
    throw new AggregateError(
      failures.map((failure) => failure.reason),
      'Some BullMQ queues failed to close.',
    )
  }
}
