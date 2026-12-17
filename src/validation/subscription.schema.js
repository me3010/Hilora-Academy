import Joi from 'joi'
import objectIdSchema from './id.schema.js'

export const renewSubscriptionSchema = Joi.object({
  studentId: objectIdSchema.required(),
  daysToAdd: Joi.number().integer().min(1).max(365).default(30),
  creditsToAdd: Joi.number().integer().min(1).max(500).required(),
  planCode: Joi.string().trim().min(2).max(60).default('standard_monthly'),
  autoRenew: Joi.boolean().optional(),
  idempotencyKey: Joi.string().trim().min(4).max(128).optional(),
  reason: Joi.string().trim().max(300).default('Subscription renewal'),
}).unknown(false)

export const adjustStudentCreditsSchema = Joi.object({
  studentId: objectIdSchema.required(),
  classSessionId: objectIdSchema.allow(null).optional(),
  entryType: Joi.string()
    .valid('grant', 'deduct', 'refund', 'adjust')
    .optional(),
  creditsDelta: Joi.number().integer().invalid(0).min(-500).max(500).required(),
  idempotencyKey: Joi.string().trim().min(4).max(128).optional(),
  reason: Joi.string().trim().max(300).default('Session balance adjustment'),
}).unknown(false)

export const renewSessionSchema = Joi.object({
  classSessionId: objectIdSchema.required(),
  extendMinutes: Joi.number()
    .integer()
    .min(-120)
    .max(240)
    .invalid(0)
    .default(30),
}).unknown(false)
