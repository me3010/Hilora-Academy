import Joi from 'joi'
import objectIdSchema from './id.schema.js'

const voiceRecordSchema = Joi.object({
  url: Joi.string().trim().uri().allow(null, '').optional(),
  storageKey: Joi.string().trim().max(300).allow(null, '').optional(),
  durationSec: Joi.number().min(0).max(3600).default(0),
  mimeType: Joi.string().trim().max(80).default('audio/webm'),
}).unknown(false)

export const listConversationsQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).default(20),
  lastId: objectIdSchema.optional(),
  search: Joi.string().trim().max(50).optional(),
  type: Joi.string()
    .valid(
      'private_session',
      'group_session',
      'admin_supervisor',
      'admin_teachers',
    )
    .optional(),
}).unknown(false)

export const addParticipantSchema = Joi.object({
  userId: objectIdSchema.required(),
  role: Joi.string()
    .valid('admin_owner', 'supervisor', 'teacher', 'student', 'parent')
    .optional(),
}).unknown(false)

export const sendMessageSchema = Joi.object({
  messageId: objectIdSchema.optional(),
  body: Joi.string().trim().max(3000).allow('').optional(),
  messageType: Joi.string()
    .valid('text', 'image', 'audio', 'video', 'system')
    .optional(),
  voiceRecord: voiceRecordSchema.allow(null).optional(),
  voiceTranscript: Joi.string().trim().max(4000).allow('').optional(),
  voiceDurationSec: Joi.number().min(0).max(3600).optional(),
}).unknown(false)

export const listMessagesQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).default(30),
  lastId: objectIdSchema.optional(),
}).unknown(false)

export const markSeenSchema = Joi.object({
  messageIds: Joi.array().items(objectIdSchema).max(100).optional(),
}).unknown(false)
export const deleteMessageSchema = Joi.object({
  scope: Joi.string().valid('for_me', 'for_everyone').default('for_me'),
}).unknown(false)
export const messageActionParamsSchema = Joi.object({
  id: objectIdSchema.required(),
  messageId: objectIdSchema.required(),
})
export const listIncidentsQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).default(20),
  lastId: objectIdSchema.optional(),
  userId: objectIdSchema.optional(),
  source: Joi.string()
    .valid('chat_text', 'chat_media', 'live_audio_stt', 'camera_monitor')
    .optional(),
  actionTaken: Joi.string()
    .valid('warning', 'session_ban', 'account_ban')
    .optional(),
  reviewedByAdmin: Joi.alternatives()
    .try(Joi.boolean(), Joi.string().valid('true', 'false'))
    .optional(),
}).unknown(false)

export const reviewIncidentSchema = Joi.object({
  reviewedByAdmin: Joi.boolean().required(),
}).unknown(false)
