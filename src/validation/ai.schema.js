import Joi from 'joi'
import objectIdSchema from './id.schema.js'

const MAX_BASE64_LENGTH = 8 * 1024 * 1024
export const bindAiSchema = Joi.object({
  classId: objectIdSchema.required(),
  audioStt: Joi.boolean().default(true),
  cameraOcr: Joi.boolean().default(true),
}).unknown(false)

export const analyzeAiSchema = Joi.object({
  classId: objectIdSchema.allow(null).optional(),
  userId: objectIdSchema.allow(null).optional(),
  conversationId: objectIdSchema.allow(null).optional(),
  transcript: Joi.string().trim().allow('').max(10000).optional(),
  extractedText: Joi.string().trim().allow('').max(10000).optional(),
  audioBase64: Joi.string()
    .trim()
    .max(MAX_BASE64_LENGTH)
    .allow(null, '')
    .optional(),
  imageMimeType: Joi.string()
    .valid('image/jpeg', 'image/png', 'image/webp')
    .default('image/jpeg'),
  audioMimeType: Joi.string()
    .valid(
      'audio/webm',
      'audio/ogg',
      'audio/mpeg',
      'audio/mp4',
      'audio/wav',
      'audio/x-wav',
      'audio/m4a',
    )
    .default('audio/webm'),
  imageBase64: Joi.string()
    .trim()
    .max(MAX_BASE64_LENGTH)
    .allow(null, '')
    .optional(),
  trackType: Joi.string().trim().max(50).allow(null, '').optional(),
  trackSource: Joi.string().trim().max(50).allow(null, '').optional(),
  autoBanAccount: Joi.boolean().default(true),
})
  .or('transcript', 'extractedText', 'audioBase64', 'imageBase64')
  .unknown(false)
