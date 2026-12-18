import mongoose from 'mongoose'
import { HTTP_STATUS } from '../config/constants.js'
import { detectExternalContact } from '../middlewares/moderationGuard.middleware.js'

import { Conversation } from '../models/conversation.model.js'
import { ModerationIncident } from '../models/moderationIncident.model.js'
import { User } from '../models/user.model.js'
import { emailQueue } from '../queues/files.queue.js'
import { revokeUserSessions } from '../redis/jwt.service.js'
import { AppError } from './appError.js'
import logger from './logger.js'

const escapeHtml = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (char) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[char],
  )

export const handleModerationViolation = async ({
  userId,
  idempotencyKey = null,
  classId = null,
  conversationId = null,
  messageId = null,
  source = 'chat_text',
  content = '',
  autoBanAccount = true,
  removeFromAllConversations = true,
  reviewedByAdmin = false,
  bannedBy = null,
}) => {
  if (!mongoose.isValidObjectId(userId)) {
    throw new AppError('Invalid moderation user ID.', HTTP_STATUS.BAD_REQUEST)
  }

  const allowedSources = [
    'chat_text',
    'chat_media',
    'live_audio_stt',
    'camera_monitor',
  ]

  if (!allowedSources.includes(source)) {
    throw new AppError('Invalid moderation source.', HTTP_STATUS.BAD_REQUEST)
  }

  const cleanContent =
    typeof content === 'string' ? content.trim().slice(0, 3000) : ''
  const scan = detectExternalContact(cleanContent)

  if (!scan.flagged) {
    throw new AppError(
      'No prohibited contact information was detected.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const user = await User.findById(userId)
    .select('_id fullName email role status')
    .lean()
    .exec()

  if (!user) {
    throw new AppError(
      'Moderation target user not found.',
      HTTP_STATUS.NOT_FOUND,
    )
  }

  const actionTaken = autoBanAccount ? 'account_ban' : 'session_ban'
  let removedFromConversations = false

  if (removeFromAllConversations || autoBanAccount) {
    const result = await Conversation.updateMany(
      { 'participants.userId': userId },
      { $pull: { participants: { userId } } },
    ).exec()
    removedFromConversations = Number(result.modifiedCount || 0) > 0
  }

  const incidentData = {
    userId,
    idempotencyKey: idempotencyKey ? String(idempotencyKey) : undefined,
    classId,
    conversationId,
    messageId,
    source,
    detectedContent: cleanContent,
    matchedRule: String(
      scan.matchedRules[0] || 'external_contact_attempt',
    ).slice(0, 300),
    actionTaken,
    removedFromConversations,
    reviewedByAdmin: Boolean(reviewedByAdmin),
    reviewedBy: reviewedByAdmin && bannedBy ? bannedBy : null,
    reviewedAt: reviewedByAdmin ? new Date() : null,
  }

  const incident = idempotencyKey
    ? await ModerationIncident.findOneAndUpdate(
        { idempotencyKey: String(idempotencyKey) },
        { $setOnInsert: incidentData },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      ).exec()
    : await ModerationIncident.create(incidentData)

  if (autoBanAccount) {
    await User.updateOne(
      { _id: userId, status: { $ne: 'banned' } },
      {
        $set: {
          status: 'banned',
          banReason: `Automatic ban due to policy violation (${source}).`,
          bannedAt: new Date(),
          bannedBy: bannedBy || null,
        },
      },
      { runValidators: true },
    ).exec()

    await revokeUserSessions(userId).catch((error) => {
      logger.error({
        message: 'Failed to revoke user sessions after moderation ban.',
        userId: String(userId),
        error: error?.message || error,
      })
    })

    try {
      const { getIO } = await import('../socket/socketServer.js')
      getIO()
        .in(`user:${String(userId)}`)
        .disconnectSockets(true)
    } catch (error) {
      logger.warn({
        message: 'Socket disconnect after account ban was unavailable.',
        userId: String(userId),
        error: error?.message || error,
      })
    }
  }

  if (user.email) {
    await emailQueue.add(
      'moderation-account-action',
      {
        to: user.email,
        subject: autoBanAccount
          ? 'HM Academy account suspended'
          : 'HM Academy class access revoked',
        html: `<div style="font-family:Arial,sans-serif;line-height:1.6"><p>Hello ${escapeHtml(user.fullName || 'User')},</p><p>${autoBanAccount ? 'Your HM Academy account has been suspended' : 'Your access to the affected class has been revoked'} due to a platform policy violation.</p><p>If you believe this action was made in error, contact the academy administration.</p></div>`,
      },
      {
        jobId: `moderation-email-${incident._id}`,
        attempts: 5,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: true,
        removeOnFail: { age: 30 * 24 * 60 * 60, count: 1000 },
      },
    )
  }

  logger.warn({
    message: 'Moderation violation processed.',
    incidentId: String(incident._id),
    userId: String(userId),
    source,
    actionTaken,
    removedFromConversations,
  })

  return {
    incident,
    flagged: true,
    actionTaken,
    removedFromConversations,
    accountBanned: Boolean(autoBanAccount),
  }
}
