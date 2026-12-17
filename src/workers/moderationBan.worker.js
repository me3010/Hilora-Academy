import logger from '../services/logger.js'
import { handleModerationViolation } from '../services/moderation.service.js'
import { createWorker } from './sync.worker.js'

const moderationBanWorker = createWorker(
  'moderation-ban-queue',
  async (job) => {
    const {
      userId,
      classId = null,
      conversationId = null,
      messageId = null,
      source = 'chat_text',
      content = '',
      autoBanAccount = true,
      removeFromAllConversations = true,
      bannedBy = null,
    } = job.data || {}

    if (!userId) {
      throw new Error(`Missing userId in moderation ban job ${job.id}`)
    }

    const result = await handleModerationViolation({
      userId,
      idempotencyKey: String(job.id),
      classId,
      conversationId,
      messageId,
      source,
      content,
      autoBanAccount,
      removeFromAllConversations,
      bannedBy,
    })

    logger.warn({
      message: '[ModerationBanWorker] Executed anti-circumvention enforcement',
      jobId: job.id,
      userId,
      actionTaken: result.actionTaken,
      removedFromConversations: result.removedFromConversations,
    })

    return {
      incidentId: result.incident._id,
      actionTaken: result.actionTaken,
      removedFromConversations: result.removedFromConversations,
    }
  },
  { concurrency: 10 },
)

export default moderationBanWorker
