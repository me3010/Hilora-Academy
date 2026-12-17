import AsyncHandler from 'express-async-handler'
import mongoose from 'mongoose'
import { HTTP_STATUS } from '../config/constants.js'
import { detectExternalContact } from '../middlewares/moderationGuard.middleware.js'
import { getCursorPagination } from '../middlewares/pagination.middleware.js'
import {
  Conversation,
  Message,
  ModerationIncident,
  User,
} from '../models/index.js'
import { emailQueue, moderationBanQueue } from '../queues/files.queue.js'
import { revokeUserSessions } from '../redis/jwt.service.js'
import { ApiResponse } from '../services/apiResponse.service.js'
import { AppError } from '../services/appError.js'
import {
  addParticipantToConversation,
  getOrCreateSupervisorsAdminGroup,
  getOrCreateTeachersAdminGroup,
  markConversationMessagesAsSeen,
} from '../services/conversation.service.js'
import { sendSecureConversationMessage } from '../services/conversationSecurity.service.js'

import { getIO } from '../socket/socketServer.js'

const resolveUserId = (req) =>
  req.currentUser?._id || req.user?._id || req.user?.userId

const assertConversationMemberOrAdmin = async (
  conversationId,
  userId,
  role,
) => {
  const conversation = await Conversation.findById(conversationId).exec()
  if (!conversation) {
    throw new AppError('Conversation not found.', HTTP_STATUS.NOT_FOUND)
  }

  const isMember = conversation.participants.some(
    (p) => String(p.userId) === String(userId),
  )

  if (!isMember && role !== 'admin') {
    throw new AppError(
      'You do not have access to this conversation.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  return conversation
}

const formatMessageForViewer = (doc, viewerId, viewerRole) => {
  const plain =
    typeof doc?.toObject === 'function' ? doc.toObject() : { ...doc }
  const isAdmin = viewerRole === 'admin'

  if (isAdmin) {
    return plain
  }

  const hiddenForMe = (plain.deletedForUsers || []).some(
    (entry) => String(entry.userId) === String(viewerId),
  )
  if (hiddenForMe) {
    return null
  }

  if (plain.isDeletedForEveryone) {
    return {
      ...plain,
      body: 'This message was deleted.',
      voiceRecord: null,
      attachments: [],
      deletedForUsers: undefined,
    }
  }

  return {
    ...plain,
    deletedForUsers: undefined,
  }
}

export const listMyConversations = AsyncHandler(async (req, res) => {
  const userId = resolveUserId(req)
  const { type, ...paginationQuery } = req.query

  const baseQuery = {
    'participants.userId': userId,
    isArchived: { $ne: true },
    ...(type ? { type } : {}),
  }

  const result = await getCursorPagination(Conversation, paginationQuery, {
    baseQuery,
    searchFields: ['title'],
    allowedFilters: [],
    sortField: 'updatedAt',
    sortOrder: 'desc',
    populate: [
      { path: 'participants.userId', select: 'fullName avatar role status' },
      { path: 'lastMessage.senderId', select: 'fullName avatar role' },
    ],
  })

  const hasConversations = Array.isArray(result.data) && result.data.length > 0
  const message = hasConversations
    ? 'Conversations retrieved successfully.'
    : 'No conversations found.'

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse(message, result.data, {
      pagination: result.pagination,
    }),
  )
})

export const syncSystemStaffGroups = AsyncHandler(async (req, res) => {
  const adminId = resolveUserId(req)

  const [supervisorsGroup, teachersGroup] = await Promise.all([
    getOrCreateSupervisorsAdminGroup({ adminId }),
    getOrCreateTeachersAdminGroup({ adminId }),
  ])

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse('System staff groups synchronized successfully.', {
      adminSupervisorGroup: supervisorsGroup,
      adminTeachersGroup: teachersGroup,
    }),
  )
})

export const addConversationParticipant = AsyncHandler(async (req, res) => {
  const roleOfActor = req.currentUser?.role || req.user?.role
  if (roleOfActor !== 'admin') {
    throw new AppError(
      'Only admins can add participants to a conversation.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  const { id } = req.params
  const { userId: targetUserId, role } = req.body

  const { conversation, added } = await addParticipantToConversation({
    conversationId: id,
    userId: targetUserId,
    role: role || null,
  })

  const message = added
    ? 'Participant added successfully.'
    : 'Participant is already in the conversation.'

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse(message, conversation, { alreadyExists: !added }))
})

export const listConversationMessages = AsyncHandler(async (req, res) => {
  const { id } = req.params
  const userId = resolveUserId(req)
  const userRole = req.currentUser?.role || req.user?.role

  await assertConversationMemberOrAdmin(id, userId, userRole)

  const result = await getCursorPagination(Message, req.query, {
    baseQuery: { conversationId: id },
    searchFields: ['body'],
    allowedFilters: [],
    sortField: '_id',
    sortOrder: 'desc',
    populate: [
      { path: 'senderId', select: 'fullName avatar role' },
      { path: 'readBy.userId', select: 'fullName avatar' },
      { path: 'deletedBy', select: 'fullName avatar role' },
    ],
  })

  const formattedMessages = Array.isArray(result.data)
    ? result.data
        .map((msg) => formatMessageForViewer(msg, userId, userRole))
        .filter(Boolean)
    : []

  const hasMessages = formattedMessages.length > 0
  const message = hasMessages
    ? 'Messages retrieved successfully.'
    : 'No messages found.'

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse(message, formattedMessages, {
      pagination: result.pagination,
    }),
  )
})

export const createConversationMessage = AsyncHandler(async (req, res) => {
  const { id } = req.params
  const senderId = resolveUserId(req)
  const {
    messageId,
    body,
    messageType,
    voiceRecord,
    voiceTranscript,
    voiceDurationSec,
  } = req.body

  if (messageId) {
    if (!mongoose.Types.ObjectId.isValid(messageId)) {
      throw new AppError('Invalid message ID.', HTTP_STATUS.BAD_REQUEST)
    }

    const existingMessage = await Message.findOne({
      _id: messageId,
      conversationId: id,
    }).exec()

    if (!existingMessage) {
      throw new AppError('Message not found.', HTTP_STATUS.NOT_FOUND)
    }

    if (String(existingMessage.senderId) !== String(senderId)) {
      throw new AppError(
        'You can only edit your own messages.',
        HTTP_STATUS.FORBIDDEN,
      )
    }

    const cleanBody = typeof body === 'string' ? body.trim() : ''
    const cleanTranscript =
      typeof voiceTranscript === 'string' ? voiceTranscript.trim() : ''
    const nextVoiceRecord =
      voiceRecord !== undefined ? voiceRecord : existingMessage.voiceRecord
    const hasVoice = Boolean(
      nextVoiceRecord?.url || nextVoiceRecord?.storageKey,
    )

    if (!cleanBody && !hasVoice) {
      throw new AppError(
        'Message content or voice recording is required.',
        HTTP_STATUS.BAD_REQUEST,
      )
    }

    const textToInspect = [cleanBody, cleanTranscript].filter(Boolean).join(' ')
    const scan = detectExternalContact(textToInspect)

    if (scan.flagged) {
      existingMessage.moderationStatus = 'blocked'
      existingMessage.flaggedKeywords = scan.matchedRules
      await existingMessage.save()

      await moderationBanQueue.add(
        'enforce-chat-violation',
        {
          userId: String(senderId),
          classId: null,
          conversationId: String(id),
          messageId: String(existingMessage._id),
          source:
            (messageType || existingMessage.messageType) === 'audio'
              ? 'live_audio_stt'
              : 'chat_text',
          content: textToInspect,
          autoBanAccount: true,
          removeFromAllConversations: true,
        },
        {
          jobId: `mod-violation-${existingMessage._id}-${Date.now()}`,
          removeOnComplete: true,
          removeOnFail: true,
        },
      )

      throw new AppError(
        'Sharing phone numbers or external social media handles is prohibited. Your session/account has been flagged for immediate ban.',
        HTTP_STATUS.FORBIDDEN,
      )
    }

    existingMessage.body = cleanBody
    if (messageType) {
      existingMessage.messageType = messageType
    }
    if (voiceRecord !== undefined) {
      existingMessage.voiceRecord = voiceRecord || undefined
    }
    if (voiceDurationSec !== undefined && existingMessage.voiceRecord) {
      existingMessage.voiceRecord.durationSec = Number(voiceDurationSec)
    }
    existingMessage.moderationStatus = 'clean'
    existingMessage.flaggedKeywords = []
    existingMessage.isEdited = true
    existingMessage.editedAt = new Date()

    await existingMessage.save()

    const latestMessage = await Message.findOne({ conversationId: id })
      .sort({ _id: -1 })
      .select('_id')
      .lean()
      .exec()

    if (
      latestMessage &&
      String(latestMessage._id) === String(existingMessage._id)
    ) {
      await Conversation.findByIdAndUpdate(id, {
        $set: {
          'lastMessage.text':
            cleanBody ||
            (existingMessage.messageType === 'audio'
              ? `Voice message (${Number(existingMessage.voiceRecord?.durationSec || 0)}s)`
              : 'Attachment'),
          'lastMessage.sentAt': existingMessage.editedAt,
        },
      }).exec()
    }

    try {
      getIO().to(`chat:${id}`).emit('message_updated', existingMessage)
    } catch {}

    return res
      .status(HTTP_STATUS.OK)
      .send(ApiResponse('Message updated successfully.', existingMessage))
  }

  const { message } = await sendSecureConversationMessage({
    conversationId: id,
    senderId,
    body,
    messageType,
    voiceRecord,
    voiceTranscript,
    voiceDurationSec,
    files: [],
    emailDelayMs: 0,
  })

  try {
    getIO().to(`chat:${id}`).emit('new_message', message)
  } catch {}

  return res
    .status(HTTP_STATUS.CREATED)
    .send(ApiResponse('Message sent successfully.', message))
})

export const markMessagesSeen = AsyncHandler(async (req, res) => {
  const { id } = req.params
  const userId = resolveUserId(req)
  const { messageIds } = req.body

  const result = await markConversationMessagesAsSeen({
    conversationId: id,
    userId,
    messageIds,
  })

  if (result.messageIds.length > 0) {
    try {
      getIO().to(`chat:${id}`).emit('messages_seen', result)
    } catch {}
  }

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('Messages marked as seen.', result))
})

export const deleteConversationMessage = AsyncHandler(async (req, res) => {
  const { id, messageId } = req.params
  const actorId = resolveUserId(req)
  const actorRole = req.currentUser?.role || req.user?.role
  const { scope = 'for_me' } = req.body || {}

  if (
    !mongoose.Types.ObjectId.isValid(id) ||
    !mongoose.Types.ObjectId.isValid(messageId)
  ) {
    throw new AppError(
      'Invalid conversation ID or message ID.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  await assertConversationMemberOrAdmin(id, actorId, actorRole)

  const message = await Message.findOne({
    _id: messageId,
    conversationId: id,
  }).exec()

  if (!message) {
    throw new AppError('Message not found.', HTTP_STATUS.NOT_FOUND)
  }

  const isSender = String(message.senderId) === String(actorId)
  const isAdmin = actorRole === 'admin'

  if (scope === 'for_everyone') {
    if (!isSender && !isAdmin) {
      throw new AppError(
        'Only the sender or an admin can delete a message for everyone.',
        HTTP_STATUS.FORBIDDEN,
      )
    }

    const deletedAt = new Date()
    message.isDeletedForEveryone = true
    message.deletedForEveryoneAt = deletedAt
    message.deletedBy = actorId
    message.deleteScope = 'for_everyone'
    await message.save()

    const latestMessage = await Message.findOne({ conversationId: id })
      .sort({ _id: -1 })
      .select('_id')
      .lean()
      .exec()

    if (latestMessage && String(latestMessage._id) === String(message._id)) {
      await Conversation.findByIdAndUpdate(id, {
        $set: {
          'lastMessage.text': 'Message deleted',
          'lastMessage.sentAt': deletedAt,
        },
      }).exec()
    }

    try {
      getIO()
        .to(`chat:${id}`)
        .emit('message_deleted', {
          conversationId: String(id),
          messageId: String(message._id),
          scope: 'for_everyone',
          isDeletedForEveryone: true,
          deletedBy: String(actorId),
          deletedAt,
          adminAudit: {
            messageId: String(message._id),
            originalBody: message.body,
            messageType: message.messageType,
            senderId: String(message.senderId),
            deletedBy: String(actorId),
            deletedAt,
            deleteScope: 'for_everyone',
          },
        })
    } catch {}

    return res.status(HTTP_STATUS.OK).send(
      ApiResponse('Message deleted for everyone.', {
        messageId: message._id,
        scope: 'for_everyone',
        isDeletedForEveryone: true,
        deletedBy: message.deletedBy,
        deletedAt: message.deletedForEveryoneAt,
        ...(isAdmin ? { message } : {}),
      }),
    )
  }

  const alreadyHiddenForUser = (message.deletedForUsers || []).some(
    (entry) => String(entry.userId) === String(actorId),
  )
  const deletedAt = new Date()

  if (!alreadyHiddenForUser) {
    message.deletedForUsers.push({
      userId: actorId,
      deletedAt,
    })
    if (!message.isDeletedForEveryone) {
      message.deleteScope = 'for_me'
    }
    await message.save()
  }

  try {
    getIO()
      .to(`chat:${id}`)
      .emit('message_deleted', {
        conversationId: String(id),
        messageId: String(message._id),
        scope: 'for_me',
        userId: String(actorId),
        deletedAt,
        adminAudit: {
          messageId: String(message._id),
          originalBody: message.body,
          messageType: message.messageType,
          senderId: String(message.senderId),
          deletedBy: String(actorId),
          deletedAt,
          deleteScope: 'for_me',
        },
      })
  } catch {}

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse('Message deleted for you.', {
      messageId: message._id,
      scope: 'for_me',
      ...(isAdmin ? { message } : {}),
    }),
  )
})

export const listModerationIncidents = AsyncHandler(async (req, res) => {
  const { userId, source, actionTaken, reviewedByAdmin, ...paginationQuery } =
    req.query

  const parsedReviewed =
    reviewedByAdmin === 'true'
      ? true
      : reviewedByAdmin === 'false'
        ? false
        : typeof reviewedByAdmin === 'boolean'
          ? reviewedByAdmin
          : undefined

  const baseQuery = {
    ...(userId ? { userId } : {}),
    ...(source ? { source } : {}),
    ...(actionTaken ? { actionTaken } : {}),
    ...(parsedReviewed !== undefined
      ? { reviewedByAdmin: parsedReviewed }
      : {}),
  }

  const result = await getCursorPagination(
    ModerationIncident,
    paginationQuery,
    {
      baseQuery,
      searchFields: ['matchedRule', 'detectedContent'],
      allowedFilters: [],
      sortField: '_id',
      sortOrder: 'desc',
      populate: [
        { path: 'userId', select: 'fullName email role status banReason' },
        { path: 'conversationId', select: 'title type' },
      ],
    },
  )

  const hasIncidents = Array.isArray(result.data) && result.data.length > 0
  const message = hasIncidents
    ? 'Moderation incidents retrieved successfully.'
    : 'No moderation incidents found.'

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse(message, result.data, {
      pagination: result.pagination,
    }),
  )
})

export const updateIncidentReviewStatus = AsyncHandler(async (req, res) => {
  const { id } = req.params
  const { reviewedByAdmin } = req.body
  const actorId = resolveUserId(req)

  const isReviewed = Boolean(reviewedByAdmin)

  const incident = await ModerationIncident.findByIdAndUpdate(
    id,
    {
      $set: {
        reviewedByAdmin: isReviewed,
        reviewedBy: isReviewed ? actorId : null,
        reviewedAt: isReviewed ? new Date() : null,
      },
    },
    { new: true },
  ).exec()

  if (!incident) {
    throw new AppError('Moderation incident not found.', HTTP_STATUS.NOT_FOUND)
  }

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('Incident review status updated.', incident))
})

export const liftUserBan = AsyncHandler(async (req, res) => {
  const { userId } = req.params

  const user = await User.findById(userId).exec()
  if (!user) {
    throw new AppError('User not found.', HTTP_STATUS.NOT_FOUND)
  }

  user.status = 'active'
  user.banReason = null
  user.bannedAt = null
  user.bannedBy = null
  await user.save()

  await revokeUserSessions(user._id).catch(() => {})

  if (user.email) {
    await emailQueue
      .add(
        'account-ban-lifted',
        {
          to: user.email,
          subject: 'Account Ban Lifted - HM Academy',
          html: `<div style="font-family: Arial, sans-serif; padding: 16px;"><h3>Account Ban Lifted</h3><p>Hello ${user.fullName || 'User'},</p><p>Your account ban has been lifted by administration. You can now sign in and use your account normally.</p></div>`,
        },
        {
          removeOnComplete: true,
          removeOnFail: true,
        },
      )
      .catch(() => {})
  }

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse('User ban lifted successfully.', {
      _id: user._id,
      status: user.status,
    }),
  )
})
