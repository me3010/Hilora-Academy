import Joi from 'joi'
import objectIdSchema from './id.schema.js'

export const listUsersQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).default(20),
  lastId: objectIdSchema.optional(),
  search: Joi.string().trim().max(50).optional(),
  role: Joi.string()
    .valid('admin', 'supervisor', 'teacher', 'student', 'parent')
    .optional(),
  status: Joi.string()
    .valid('pending_approval', 'active', 'suspended', 'banned')
    .optional(),
  country: Joi.string().trim().uppercase().min(2).max(15).optional(),
}).unknown(false)
