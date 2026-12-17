import mongoose from 'mongoose'
import { Conversation } from '../models/index.js'
import { markConversationMessagesAsSeen } from '../services/conversation.service.js'
import { sendSecureConversationMessage } from '../services/conversationSecurity.service.js'
import logger from '../services/logger.js'

const getUserId = (socket) => socket.user?.userId

const sendError = (callback, message) => {
  if (typeof callback === 'function') {
    callback({
      status: 'error',
      message,
    })
  }
}

const sendSuccess = (callback, data) => {
  if (typeof callback === 'function') {
    callback({
      status: 'success',
      data,
    })
  }
}

const isValidId = (id) =>
  typeof id === 'string' && mongoose.Types.ObjectId.isValid(id)

const isConversationMember = async (conversationId, userId) => {
  return Boolean(
    await Conversation.exists({
      _id: conversationId,
      'participants.userId': userId,
      isArchived: { $ne: true },
    }),
  )
}

export const registerChatHandlers = (io, socket) => {
  const userId = getUserId(socket)

  if (!userId) {
    socket.disconnect(true)
    return
  }

  socket.on('join_chat', async (conversationId, callback) => {
    try {
      if (!isValidId(conversationId)) {
        return sendError(callback, 'Invalid conversation ID.')
      }

      const allowed = await isConversationMember(conversationId, userId)

      if (!allowed) {
        return sendError(
          callback,
          'You are not authorized to join this conversation.',
        )
      }

      await socket.join(`chat:${conversationId}`)

      return sendSuccess(callback, {
        conversationId,
        message: 'Joined conversation successfully.',
      })
    } catch (error) {
      logger.error({
        message: 'Socket join_chat failed.',
        userId,
        error: error?.message || error,
      })

      return sendError(callback, 'Unable to join conversation.')
    }
  })

  socket.on('leave_chat', async (conversationId, callback) => {
    if (!isValidId(conversationId)) {
      return sendError(callback, 'Invalid conversation ID.')
    }

    await socket.leave(`chat:${conversationId}`)

    return sendSuccess(callback, {
      conversationId,
      message: 'Left conversation successfully.',
    })
  })

  socket.on('send_message', async (data, callback) => {
    try {
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return sendError(callback, 'Invalid message payload.')
      }

      const {
        conversationId,
        content,
        body,
        messageContent,
        voiceRecord,
        voiceTranscript,
        voiceDurationSec,
      } = data

      if (!isValidId(conversationId)) {
        return sendError(callback, 'Invalid conversation ID.')
      }

      const text =
        typeof body === 'string'
          ? body
          : typeof content === 'string'
            ? content
            : typeof messageContent === 'string'
              ? messageContent
              : ''

      if (text.length > 4000) {
        return sendError(
          callback,
          'Message is too long. Maximum is 4000 characters.',
        )
      }

      if (
        typeof voiceTranscript === 'string' &&
        voiceTranscript.length > 10000
      ) {
        return sendError(callback, 'Voice transcript is too long.')
      }

      if (
        voiceDurationSec !== undefined &&
        (!Number.isFinite(Number(voiceDurationSec)) ||
          Number(voiceDurationSec) < 0 ||
          Number(voiceDurationSec) > 3600)
      ) {
        return sendError(callback, 'Invalid voice duration.')
      }

      if (voiceRecord !== undefined && voiceRecord !== null) {
        if (typeof voiceRecord !== 'object' || Array.isArray(voiceRecord)) {
          return sendError(callback, 'Invalid voice recording.')
        }

        const allowedKeys = ['url', 'storageKey', 'durationSec', 'mimeType']

        if (
          Object.keys(voiceRecord).some((key) => !allowedKeys.includes(key))
        ) {
          return sendError(callback, 'Invalid voice recording fields.')
        }
      }

      const { message } = await sendSecureConversationMessage({
        conversationId,
        senderId: userId,
        body: text,
        voiceRecord,
        voiceTranscript:
          typeof voiceTranscript === 'string' ? voiceTranscript : '',
        voiceDurationSec: Number(voiceDurationSec || 0),
      })

       io.to(`chat:${conversationId}`).emit('new_message', message)

      return sendSuccess(callback, message)
    } catch (error) {
      logger.warn({
        message: 'Socket send_message rejected or failed.',
        userId,
        error: error?.message || error,
      })

      return sendError(
        callback,
        error?.statusCode === 403 ? error.message : 'Unable to send message.',
      )
    }
  })

  socket.on('mark_seen', async (data, callback) => {
    try {
      const { conversationId, messageIds = [] } = data || {}

      if (!isValidId(conversationId)) {
        return sendError(callback, 'Invalid conversation ID.')
      }

      if (
        !Array.isArray(messageIds) ||
        messageIds.length > 100 ||
        messageIds.some((id) => !isValidId(id))
      ) {
        return sendError(callback, 'Invalid message IDs.')
      }

      const result = await markConversationMessagesAsSeen({
        conversationId,
        userId,
        messageIds,
      })

      if (result.messageIds.length > 0) {
        io.to(`chat:${conversationId}`).emit('messages_seen', result)
      }

      return sendSuccess(callback, result)
    } catch (error) {
      logger.warn({
        message: 'Socket mark_seen failed.',
        userId,
        error: error?.message || error,
      })

      return sendError(callback, 'Unable to mark messages as seen.')
    }
  })

  socket.on('disconnect', () => {
    logger.debug({
      message: 'Chat handlers disconnected.',
      userId,
      socketId: socket.id,
    })
  })
}
