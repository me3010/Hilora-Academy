import express from 'express'
import { HTTP_STATUS } from '../config/constants.js'

import {
  createCourse,
  createEvaluation,
  createMaterial,
  listCourses,
  listEvaluations,
  listFavorites,
  listMaterials,
  toggleFavorite,
  updateCourse,
  updateMaterial,
} from '../controllers/academicEngagement.controller.js'
import { requireActiveAccount } from '../middlewares/approvalGuard.middleware.js'
import {
  authenticate,
  authorize,
} from '../middlewares/authentication.middleware.js'
import { cache } from '../middlewares/cache.middleware.js'
import { clearCache } from '../middlewares/clearCache.middleware.js'
import { withLock } from '../middlewares/lock.middleware.js'
import upload, {
  validateUploadedFiles,
} from '../middlewares/upload.middleware.js'
import validate from '../middlewares/validation.middleware.js'
import { AppError } from '../services/appError.js'
import {
  createCourseSchema,
  createEvaluationSchema,
  createMaterialSchema,
  listCoursesQuerySchema,
  listEvaluationsQuerySchema,
  listFavoritesQuerySchema,
  listMaterialsQuerySchema,
  updateCourseSchema,
  updateMaterialSchema,
  upsertFavoriteSchema,
} from '../validation/academicEngagement.schema.js'
import objectIdSchema from '../validation/id.schema.js'

const router = express.Router()

const isProduction = process.env.NODE_ENV === 'production'

const enforceMaterialRequestFormat = (req, _res, next) => {
  if (!isProduction) {
    return next()
  }

  const contentType = String(req.headers['content-type'] || '').toLowerCase()
  if (!contentType.includes('multipart/form-data')) {
    return next(
      new AppError(
        'In production, material endpoints require multipart/form-data.',
        HTTP_STATUS.UNSUPPORTED_MEDIA_TYPE || HTTP_STATUS.BAD_REQUEST,
      ),
    )
  }

  return next()
}

router.use(authenticate, requireActiveAccount)

// Courses
router.get(
  '/courses',
  validate(listCoursesQuerySchema, 'query'),
  cache(180),
  listCourses,
)

router.post(
  '/courses',
  authorize('admin', 'supervisor'),
  validate(createCourseSchema),
  withLock((req) => `course:create:${req.body.title}`),
  clearCache('/academicEngagement/courses'),
  createCourse,
)

router.patch(
  '/courses/:id',
  authorize('admin', 'supervisor'),
  validate(objectIdSchema, 'params'),
  validate(updateCourseSchema),
  withLock((req) => `course:update:${req.params.id}`),
  clearCache('/academicEngagement/courses'),
  updateCourse,
)

// Materials
router.get(
  '/materials',
  validate(listMaterialsQuerySchema, 'query'),
  cache(120),
  listMaterials,
)

router.post(
  '/materials',
  authorize('admin', 'supervisor', 'teacher'),
  enforceMaterialRequestFormat,
  upload.array('file'),
  validateUploadedFiles,
  validate(createMaterialSchema),
  withLock((req) => `material:create:${req.body.courseId}:${req.body.title}`),
  clearCache('/academicEngagement/materials'),
  createMaterial,
)

router.patch(
  '/materials/:id',
  authorize('admin', 'supervisor', 'teacher'),
  validate(objectIdSchema, 'params'),
  enforceMaterialRequestFormat,
  upload.array('file'),
  validateUploadedFiles,
  validate(updateMaterialSchema),
  withLock((req) => `material:update:${req.params.id}`),
  clearCache('/academicEngagement/materials'),
  updateMaterial,
)

// Evaluations
router.get(
  '/evaluations',
  validate(listEvaluationsQuerySchema, 'query'),
  listEvaluations,
)

router.post(
  '/evaluations',
  validate(createEvaluationSchema),
  withLock(
    (req) =>
      `evaluation:create:${req.user?._id || req.user?.userId}:${req.body.targetUserId}:${req.body.classSessionId || 'general'}`,
  ),
  createEvaluation,
)

// Favorites

router.get(
  '/favorites',
  validate(listFavoritesQuerySchema, 'query'),
  listFavorites,
)

router.post(
  '/favorites/toggle',
  validate(upsertFavoriteSchema),
  withLock(
    (req) =>
      `favorite:toggle:${req.user?._id || req.user?.userId}:${req.body.targetUserId}:${req.body.favoriteType}`,
  ),
  toggleFavorite,
)

export default router
