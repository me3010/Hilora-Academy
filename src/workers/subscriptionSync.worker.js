import { ClassSession } from '../models/index.js'
import logger from '../services/logger.js'
import { createWorker } from './sync.worker.js'

const subscriptionSyncWorker = createWorker(
  'subscription-sync-queue',
  async (job) => {
    const { taskType, payload = {} } = job.data || {}
    if (taskType === 'recording_sync') {
      const session = await ClassSession.findById(payload.classId).exec()
      if (!session)
        throw new Error('Class session not found for recording sync.')
      session.recordingUrl = payload.recordingUrl
      session.recordingStatus = 'available'
      await session.save()
      return { taskType, classId: String(session._id), synced: true }
    }
    logger.warn({
      message: 'Unknown subscription sync task ignored',
      taskType,
      jobId: job.id,
    })
    return { skipped: true, taskType: taskType || null }
  },
  { concurrency: 5 },
)

export default subscriptionSyncWorker
