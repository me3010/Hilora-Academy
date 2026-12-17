import Joi from 'joi'
import objectIdSchema from './id.schema.js'

export const listCoursesQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).default(20),
  lastId: objectIdSchema.optional(),
  search: Joi.string().trim().max(50).optional(),
  type: Joi.string().trim().lowercase().max(80).optional(),
  isActive: Joi.boolean().optional(),
}).unknown(false)

export const createCourseSchema = Joi.object({
  title: Joi.string().trim().min(2).max(160).required(),
  type: Joi.string().trim().lowercase().min(2).max(80).required(),
  categories: Joi.array().items(Joi.string().trim().max(100)).default([]),
  description: Joi.string().trim().max(1000).allow('').default(''),
  isActive: Joi.boolean().default(true),
}).unknown(false)

export const updateCourseSchema = createCourseSchema
  .fork(['title', 'type', 'categories', 'description', 'isActive'], (schema) =>
    schema.optional(),
  )
  .min(1)

export const listMaterialsQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).default(20),
  lastId: objectIdSchema.optional(),
  search: Joi.string().trim().max(50).optional(),
  courseId: objectIdSchema.optional(),
  category: Joi.string().trim().lowercase().max(100).optional(),
  gradeLevel: Joi.string().trim().lowercase().max(100).optional(),
  kind: Joi.string().trim().lowercase().max(50).optional(),
  isActive: Joi.boolean().optional(),
}).unknown(false)

export const createMaterialSchema = Joi.object({
  courseId: objectIdSchema.required(),
  category: Joi.string().trim().lowercase().max(100).required(),
  gradeLevel: Joi.string().trim().lowercase().max(100).required(),
  title: Joi.string().trim().min(2).max(200).required(),
  kind: Joi.string().trim().lowercase().max(50).required(),
  urls: Joi.array()
    .items(Joi.string().trim().uri().max(2048))
    .min(1)
    .optional(),
  isActive: Joi.boolean().default(true),
}).unknown(false)

export const updateMaterialSchema = createMaterialSchema
  .fork(['category', 'gradeLevel', 'title', 'kind', 'urls', 'isActive'], (s) =>
    s.optional(),
  )
  .fork(['courseId'], (s) => s.forbidden())
  .min(1)

const criteriaSchema = Joi.object({
  clarity: Joi.number().integer().min(1).max(5).allow(null).default(null),
  punctuality: Joi.number().integer().min(1).max(5).allow(null).default(null),
  engagement: Joi.number().integer().min(1).max(5).allow(null).default(null),
  homeworkCompletion: Joi.number()
    .integer()
    .min(1)
    .max(5)
    .allow(null)
    .default(null),
}).unknown(false)

export const createEvaluationSchema = Joi.object({
  evaluationType: Joi.string()
    .valid('teacher_rating', 'student_evaluation')
    .required(),
  targetUserId: objectIdSchema.required(),
  classSessionId: objectIdSchema.allow(null).optional(),
  rating: Joi.number().min(1).max(5).allow(null).default(null),
  criteria: criteriaSchema.optional(),
  comment: Joi.string().trim().max(1000).allow('').default(''),
}).unknown(false)

export const listEvaluationsQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).default(20),
  lastId: objectIdSchema.optional(),
  targetUserId: objectIdSchema.optional(),
  evaluationType: Joi.string()
    .valid('teacher_rating', 'student_evaluation')
    .optional(),
}).unknown(false)

export const upsertFavoriteSchema = Joi.object({
  targetUserId: objectIdSchema.required(),
  favoriteType: Joi.string()
    .valid('favorite_teacher', 'favorite_student')
    .required(),
  note: Joi.string().trim().max(300).allow(null, '').optional(),
}).unknown(false)

export const listFavoritesQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).default(20),
  lastId: objectIdSchema.optional(),
  favoriteType: Joi.string()
    .valid('favorite_teacher', 'favorite_student')
    .optional(),
}).unknown(false)
