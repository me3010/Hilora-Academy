import express from 'express'
import {
  addConversationParticipant,
  createConversationMessage,
  deleteConversationMessage,
  liftUserBan,
  listConversationMessages,
  listModerationIncidents,
  listMyConversations,
  markMessagesSeen,
  syncSystemStaffGroups,
  updateIncidentReviewStatus,
} from '../controllers/chat.controller.js'
import { requireActiveAccount } from '../middlewares/approvalGuard.middleware.js'
import {
  authenticate,
  authorize,
} from '../middlewares/authentication.middleware.js'
import { cache } from '../middlewares/cache.middleware.js'
import { clearCache } from '../middlewares/clearCache.middleware.js'
import { withLock } from '../middlewares/lock.middleware.js'
import validate from '../middlewares/validation.middleware.js'
import {
  addParticipantSchema,
  deleteMessageSchema,
  listConversationsQuerySchema,
  listIncidentsQuerySchema,
  listMessagesQuerySchema,
  markSeenSchema,
  messageActionParamsSchema,
  reviewIncidentSchema,
  sendMessageSchema,
} from '../validation/chat.schema.js'
import objectIdSchema from '../validation/id.schema.js'

const router = express.Router()

router.use(authenticate, requireActiveAccount)

router.get(
  '/conversations',
  validate(listConversationsQuerySchema, 'query'),
  cache(60),
  listMyConversations,
)

router.post(
  '/conversations/system/sync',
  authorize('admin'),
  withLock(() => 'chat:system:sync'),
  clearCache('/chats/conversations'),
  syncSystemStaffGroups,
)

router.post(
  '/conversations/:id/participants',
  authorize('admin'),
  validate(objectIdSchema, 'params'),
  validate(addParticipantSchema),
  withLock((req) => `chat:participant:${req.params.id}:${req.body.userId}`),
  clearCache('/chats/conversations'),
  addConversationParticipant,
)

router.get(
  '/conversations/:id/messages',
  validate(objectIdSchema, 'params'),
  validate(listMessagesQuerySchema, 'query'),
  listConversationMessages,
)

router.post(
  '/conversations/:id/messages',
  validate(objectIdSchema, 'params'),
  validate(sendMessageSchema),
  withLock(
    (req) => `chat:send:${req.user?._id || req.user?.userId}:${req.params.id}`,
    2000,
  ),
  clearCache('/chats/conversations'),
  createConversationMessage,
)

router.post(
  '/conversations/:id/seen',
  validate(objectIdSchema, 'params'),
  validate(markSeenSchema),
  markMessagesSeen,
)

router.delete(
  '/conversations/:id/messages/:messageId',
  validate(messageActionParamsSchema, 'params'),
  validate(deleteMessageSchema),
  withLock(
    (req) =>
      `chat:delete:${req.user?._id || req.user?.userId}:${req.params.messageId}`,
    2000,
  ),
  clearCache('/chats/conversations'),
  deleteConversationMessage,
)

router.get(
  '/moderation/incidents',
  authorize('admin', 'supervisor'),
  validate(listIncidentsQuerySchema, 'query'),
  listModerationIncidents,
)

router.patch(
  '/moderation/incidents/:id/review',
  authorize('admin'),
  validate(objectIdSchema, 'params'),
  validate(reviewIncidentSchema),
  updateIncidentReviewStatus,
)

router.post(
  '/moderation/unban/:userId',
  authorize('admin'),
  validate(objectIdSchema.label('userId'), 'params'),
  withLock((req) => `moderation:unban:${req.params.userId}`),
  liftUserBan,
)

export default router
