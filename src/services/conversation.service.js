import mongoose from 'mongoose'
import { HTTP_STATUS } from '../config/constants.js'
import { detectExternalContact } from '../middlewares/moderationGuard.middleware.js'
import { Conversation } from '../models/conversation.model.js'
import { Message } from '../models/message.model.js'
import { User } from '../models/user.model.js'
import { emailQueue, moderationBanQueue } from '../queues/files.queue.js'
import { AppError } from './appError.js'
import { uploadFiles } from './cloudinary.service.js'
import logger from './logger.js'

const normalizeParticipant = (user, roleOverride = null) => ({
  userId: user._id,
  role: roleOverride || user.role,
  joinedAt: new Date(),
})

const syncConversationParticipants = async (
  conversation,
  desiredParticipants,
) => {
  const desiredMap = new Map(
    desiredParticipants.map((p) => [String(p.userId), p]),
  )
  const currentMap = new Map(
    conversation.participants.map((p) => [String(p.userId), p]),
  )

  let changed = false

  const filtered = conversation.participants.filter((p) => {
    const id = String(p.userId)
    const desired = desiredMap.get(id)
    if (!desired) {
      changed = true
      return false
    }
    if (desired.role && p.role !== desired.role) {
      p.role = desired.role
      changed = true
    }
    return true
  })

  for (const [id, desired] of desiredMap.entries()) {
    if (!currentMap.has(id)) {
      filtered.push(desired)
      changed = true
    }
  }

  if (changed) {
    conversation.participants = filtered
    await conversation.save()
  }

  return conversation
}

const mapMimeToAttachmentKind = (mime = '') => {
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  return 'file'
}

const resolveMessageType = ({
  requestedType,
  uploadedItems,
  hasVoice,
  hasBody,
}) => {
  if (
    requestedType &&
    ['text', 'image', 'audio', 'video', 'system'].includes(requestedType)
  ) {
    return requestedType
  }
  if (hasVoice) return 'audio'
  if (uploadedItems.length > 0) {
    const firstMime = uploadedItems[0].mimeType || ''
    if (firstMime.startsWith('audio/')) return 'audio'
    if (firstMime.startsWith('video/')) return 'video'
    if (firstMime.startsWith('image/')) return 'image'
    return 'text'
  }
  return hasBody ? 'text' : 'text'
}

export const getPrimaryAdmin = async (adminId = null) => {
  if (adminId) {
    const specificAdmin = await User.findById(adminId)
      .select('_id fullName email role status')
      .lean()
      .exec()
    if (specificAdmin) return specificAdmin
  }

  const admin = await User.findOne({ role: 'admin', status: 'active' })
    .select('_id fullName email role status')
    .sort({ createdAt: 1 })
    .lean()
    .exec()

  if (!admin) {
    throw new AppError(
      'No active admin account found in the system.',
      HTTP_STATUS.NOT_FOUND,
    )
  }

  return admin
}

export const addParticipantToConversation = async ({
  conversationId,
  userId,
  role = null,
}) => {
  if (
    !mongoose.Types.ObjectId.isValid(conversationId) ||
    !mongoose.Types.ObjectId.isValid(userId)
  ) {
    throw new AppError(
      'Invalid conversation ID or user ID.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const [conversation, user] = await Promise.all([
    Conversation.findById(conversationId).exec(),
    User.findById(userId).select('_id role status isBanned').lean().exec(),
  ])

  if (!conversation) {
    throw new AppError('Conversation not found.', HTTP_STATUS.NOT_FOUND)
  }
  if (!user) {
    throw new AppError('Target user not found.', HTTP_STATUS.NOT_FOUND)
  }
  if (user.status !== 'active' || user.isBanned) {
    throw new AppError(
      'Target user account is inactive or banned and cannot be added.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const alreadyMember = conversation.participants.some(
    (p) => String(p.userId) === String(user._id),
  )

  if (alreadyMember) {
    return {
      conversation,
      added: false,
    }
  }

  const updatedConversation = await Conversation.findOneAndUpdate(
    {
      _id: conversation._id,
      'participants.userId': { $ne: user._id },
    },
    {
      $push: {
        participants: normalizeParticipant(user, role),
      },
    },
    { new: true },
  ).exec()

  if (!updatedConversation) {
    const freshConversation = await Conversation.findById(
      conversation._id,
    ).exec()
    return {
      conversation: freshConversation,
      added: false,
    }
  }

  return {
    conversation: updatedConversation,
    added: true,
  }
}

/**
 * Ensures a private conversation exists between a parent (`parent` / guardian)
 * and the primary admin.
 */
export const getOrCreateParentAdminChat = async ({
  parentId,
  adminId = null,
  title = null,
} = {}) => {
  if (!parentId || !mongoose.Types.ObjectId.isValid(parentId)) {
    throw new AppError('Valid parent ID is required.', HTTP_STATUS.BAD_REQUEST)
  }

  const [parent, admin] = await Promise.all([
    User.findById(parentId).select('_id fullName role guardianInfo').exec(),
    getPrimaryAdmin(adminId),
  ])

  if (!parent) {
    throw new AppError('Parent user not found.', HTTP_STATUS.NOT_FOUND)
  }

  let conversation = await Conversation.findOne({
    type: 'private_session',
    isSystemManaged: false,
    isArchived: { $ne: true },
    'participants.userId': { $all: [parent._id, admin._id] },
  }).exec()

  if (!conversation) {
    conversation = await Conversation.create({
      type: 'private_session',
      title: title || `${parent.fullName || 'Parent'} - Admin`,
      isSystemManaged: false,
      createdBy: parent._id,
      participants: [
        normalizeParticipant(admin, 'admin_owner'),
        normalizeParticipant(parent, parent.role || 'parent'),
      ],
      isArchived: false,
    })
  }

  if (parent.guardianInfo && !parent.guardianInfo.adminConversationId) {
    parent.guardianInfo.adminConversationId = conversation._id
    await parent.save().catch(() => {})
  }

  return conversation
}

/**
 * Ensures the system-managed Supervisors + Admin group (`admin_supervisor`)
 * exists and stays synced with active supervisors and the admin.
 */
export const getOrCreateSupervisorsAdminGroup = async ({
  title = 'Supervisors & Admin',
  adminId = null,
} = {}) => {
  const admin = await getPrimaryAdmin(adminId)

  const conversation = await Conversation.findOne({
    type: 'admin_supervisor',
    isSystemManaged: true,
    isArchived: { $ne: true },
  }).exec()

  const supervisors = await User.find({
    role: 'supervisor',
    status: 'active',
  })
    .select('_id role')
    .lean()
    .exec()

  const desiredParticipants = [
    normalizeParticipant(admin, 'admin_owner'),
    ...supervisors.map((u) => normalizeParticipant(u, 'supervisor')),
  ]

  if (!conversation) {
    return Conversation.create({
      type: 'admin_supervisor',
      title,
      isSystemManaged: true,
      createdBy: admin._id,
      participants: desiredParticipants,
      isArchived: false,
    })
  }

  return syncConversationParticipants(conversation, desiredParticipants)
}

/**
 * Ensures the system-managed Teachers + Admin group (`admin_teachers`)
 * exists and stays synced with active teachers and the admin.
 */
export const getOrCreateTeachersAdminGroup = async ({
  title = 'Teachers & Admin',
  adminId = null,
} = {}) => {
  const admin = await getPrimaryAdmin(adminId)

  const conversation = await Conversation.findOne({
    type: 'admin_teachers',
    isSystemManaged: true,
    isArchived: { $ne: true },
  }).exec()

  const teachers = await User.find({
    role: 'teacher',
    status: 'active',
  })
    .select('_id role')
    .lean()
    .exec()

  const desiredParticipants = [
    normalizeParticipant(admin, 'admin_owner'),
    ...teachers.map((u) => normalizeParticipant(u, 'teacher')),
  ]

  if (!conversation) {
    return Conversation.create({
      type: 'admin_teachers',
      title,
      isSystemManaged: true,
      createdBy: admin._id,
      participants: desiredParticipants,
      isArchived: false,
    })
  }

  return syncConversationParticipants(conversation, desiredParticipants)
}

/**
 * Automatically adds ONLY supervisors or teachers (alongside admin) to their
 * dedicated system group (`admin_supervisor` / `admin_teachers`).
 * Students and parents are never auto-joined here.
 */
export const autoJoinStaffToAdminGroup = async (userDoc, adminId = null) => {
  if (!userDoc?._id || !userDoc?.role) return null

  if (userDoc.role === 'supervisor') {
    return getOrCreateSupervisorsAdminGroup({ adminId })
  }

  if (userDoc.role === 'teacher') {
    return getOrCreateTeachersAdminGroup({ adminId })
  }

  if (userDoc.role === 'admin') {
    const [supGroup, teaGroup] = await Promise.all([
      getOrCreateSupervisorsAdminGroup({ adminId: userDoc._id }),
      getOrCreateTeachersAdminGroup({ adminId: userDoc._id }),
    ])
    return [supGroup, teaGroup]
  }

  return null
}

export const sendConversationMessage = async ({
  conversationId,
  senderId,
  body = '',
  messageType = null,
  voiceRecord = null,
  voiceTranscript = '',
  voiceDurationSec = 0,
  files = [],
  emailDelayMs = 0,
}) => {
  if (
    !mongoose.Types.ObjectId.isValid(conversationId) ||
    !mongoose.Types.ObjectId.isValid(senderId)
  ) {
    throw new AppError(
      'Invalid conversation ID or sender ID.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const [conversation, sender] = await Promise.all([
    Conversation.findById(conversationId).exec(),
    User.findById(senderId).select('_id status isBanned role').lean().exec(),
  ])

  if (!conversation) {
    throw new AppError('Conversation not found.', HTTP_STATUS.NOT_FOUND)
  }

  if (sender?.status !== 'active' || sender.isBanned) {
    throw new AppError(
      'Sender account is inactive or restricted.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  if (conversation.isArchived) {
    throw new AppError(
      'Cannot send messages to an archived conversation.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const isMember = conversation.participants.some(
    (p) => String(p.userId) === String(senderId),
  )
  if (!isMember) {
    throw new AppError(
      'You are not a participant in this conversation.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  const hasVoiceInput = Boolean(voiceRecord?.url || voiceRecord?.storageKey)
  const hasFiles = Array.isArray(files) && files.length > 0
  const cleanBody = typeof body === 'string' ? body.trim() : ''
  const cleanTranscript =
    typeof voiceTranscript === 'string' ? voiceTranscript.trim() : ''

  if (!cleanBody && !hasVoiceInput && !hasFiles) {
    throw new AppError(
      'Message content, attachment, or voice recording is required.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const textToInspect = [cleanBody, cleanTranscript].filter(Boolean).join(' ')
  const scan = detectExternalContact(textToInspect)

  const uploadedItems = hasFiles
    ? (await uploadFiles(files, 'hm_academy/conversations')) || []
    : []

  const resolvedType = resolveMessageType({
    requestedType: messageType,
    uploadedItems,
    hasVoice: hasVoiceInput,
    hasBody: cleanBody.length > 0,
  })

  let resolvedVoiceRecord = null
  const attachments = []

  if (hasVoiceInput) {
    resolvedVoiceRecord = {
      url: voiceRecord.url || null,
      storageKey: voiceRecord.storageKey || null,
      durationSec: Number(voiceDurationSec || voiceRecord.durationSec || 0),
      mimeType: voiceRecord.mimeType || 'audio/webm',
    }
  }

  for (const item of uploadedItems) {
    const isAudio = (item.mimeType || '').startsWith('audio/')
    if (resolvedType === 'audio' && isAudio && !resolvedVoiceRecord) {
      resolvedVoiceRecord = {
        url: item.url,
        storageKey: item.publicId,
        durationSec: Number(voiceDurationSec || item.durationSec || 0),
        mimeType: item.mimeType || 'audio/webm',
      }
    } else {
      attachments.push({
        kind: mapMimeToAttachmentKind(item.mimeType),
        url: item.url,
        publicId: item.publicId,
        mimeType: item.mimeType,
        sizeBytes: item.sizeBytes || 0,
        durationSec: item.durationSec || 0,
      })
    }
  }

  if (scan.flagged) {
    const blockedMsg = await Message.create({
      conversationId: conversation._id,
      senderId,
      messageType: resolvedType,
      body:
        cleanBody ||
        cleanTranscript ||
        '[Message blocked due to policy violation]',
      voiceRecord: resolvedVoiceRecord || undefined,
      attachments,
      moderationStatus: 'blocked',
      flaggedKeywords: scan.matchedRules,
    })

    await moderationBanQueue.add(
      'enforce-chat-violation',
      {
        userId: String(senderId),
        classId: null,
        conversationId: String(conversation._id),
        messageId: String(blockedMsg._id),
        source: resolvedType === 'audio' ? 'live_audio_stt' : 'chat_text',
        content: textToInspect,
        autoBanAccount: true,
        removeFromAllConversations: true,
      },
      {
        jobId: `mod-violation-${blockedMsg._id}`,
        removeOnComplete: true,
        removeOnFail: true,
      },
    )

    throw new AppError(
      'Sharing phone numbers or external social media handles is prohibited. Your session/account has been flagged for immediate ban.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  const snippetText =
    cleanBody ||
    (resolvedType === 'audio'
      ? `Voice message (${Number(resolvedVoiceRecord?.durationSec || 0)}s)`
      : resolvedType === 'video'
        ? 'Video attachment'
        : resolvedType === 'image'
          ? 'Image attachment'
          : attachments.length > 0
            ? 'File attachment'
            : '')

  const message = await Message.create({
    conversationId: conversation._id,
    senderId,
    messageType: resolvedType,
    body: cleanBody,
    voiceRecord: resolvedVoiceRecord || undefined,
    attachments,
    moderationStatus: 'clean',
    flaggedKeywords: [],
    readBy: [{ userId: senderId, readAt: new Date() }],
  })

  conversation.lastMessage = {
    text: snippetText,
    senderId,
    sentAt: message.createdAt || new Date(),
  }
  await conversation.save()

  const recipientIds = conversation.participants
    .map((p) => String(p.userId))
    .filter((id) => id !== String(senderId))

  if (recipientIds.length > 0) {
    await emailQueue.add(
      'dispatch-chat-message-email',
      {
        conversationId: String(conversation._id),
        conversationTitle: conversation.title || 'HM Academy Chat',
        messageId: String(message._id),
        recipientIds,
        snippet: snippetText.slice(0, 200),
      },
      {
        jobId: `chat-email-fallback-${conversation._id}-${message._id}`,
        delay: emailDelayMs,
        removeOnComplete: true,
        removeOnFail: true,
      },
    )
  }

  return {
    message,
    recipientIds,
  }
}

export const markConversationMessagesAsSeen = async ({
  conversationId,
  userId,
  messageIds = [],
}) => {
  if (
    !mongoose.Types.ObjectId.isValid(conversationId) ||
    !mongoose.Types.ObjectId.isValid(userId)
  ) {
    throw new AppError(
      'Invalid conversation ID or user ID.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const conversation = await Conversation.findById(conversationId)
    .select('_id participants')
    .lean()
    .exec()

  if (!conversation) {
    throw new AppError('Conversation not found.', HTTP_STATUS.NOT_FOUND)
  }

  const isMember = conversation.participants.some(
    (p) => String(p.userId) === String(userId),
  )
  if (!isMember) {
    throw new AppError(
      'You are not a participant in this conversation.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  const validMessageIds = Array.isArray(messageIds)
    ? messageIds.filter((mid) => mongoose.Types.ObjectId.isValid(mid))
    : []

  const seenAt = new Date()
  const filter = {
    conversationId: conversation._id,
    senderId: { $ne: userId },
    'readBy.userId': { $ne: userId },
    ...(validMessageIds.length > 0 ? { _id: { $in: validMessageIds } } : {}),
  }

  const targetMessages = await Message.find(filter).select('_id').lean().exec()
  const updatedIds = targetMessages.map((m) => String(m._id))

  if (updatedIds.length > 0) {
    await Message.updateMany(
      { _id: { $in: updatedIds } },
      {
        $push: {
          readBy: {
            userId,
            readAt: seenAt,
          },
        },
      },
    ).exec()
  }

  return {
    conversationId: String(conversation._id),
    seenByUserId: String(userId),
    seenAt,
    messageIds: updatedIds,
  }
}

export const dispatchMessageEmails = async (
  {
    conversationId,
    conversationTitle = 'HM Academy Chat',
    messageId,
    recipientIds = [],
    snippet = '',
  },
  sendEmailFn,
) => {
  if (!messageId || !Array.isArray(recipientIds) || recipientIds.length === 0) {
    return { sentCount: 0 }
  }

  const msg = await Message.findById(messageId).lean().exec()
  if (!msg || msg.moderationStatus === 'blocked') {
    return { sentCount: 0 }
  }

  const users = await User.find({
    _id: { $in: recipientIds },
    status: 'active',
    email: { $exists: true, $ne: null },
  })
    .select('_id fullName email')
    .lean()
    .exec()

  let sentCount = 0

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

  for (const user of users) {
    if (typeof sendEmailFn === 'function') {
      await sendEmailFn({
        to: user.email,
        subject: `New message in ${conversationTitle} - HM Academy`,
        html: `<p>Hello ${escapeHtml(user.fullName || 'User')},</p><p>You have an unread message in <strong>${escapeHtml(conversationTitle)}</strong>:</p><blockquote>${escapeHtml(snippet)}</blockquote><p>Please sign in to HM Academy to view and reply to the conversation.</p>`,
      })
      sentCount += 1
    }
  }

  logger.info({
    message: 'Dispatched chat message email notifications',
    conversationId,
    messageId,
    sentCount,
  })

  return { sentCount }
}
