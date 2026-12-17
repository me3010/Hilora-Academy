import express from 'express'
import {
  approveUserAccount,
  createUserByAdmin,
  getMe,
  getMyChildren,
  getUserById,
  listUsers,
  unbanUserAccount,
  updateMe,
  updateUserByAdmin,
} from '../controllers/user.controller.js'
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
import {
  createUserSchema,
  unbanUserSchema,
  updateUserSchema,
} from '../validation/auth.schema.js'
import objectIdSchema from '../validation/id.schema.js'
import { listUsersQuerySchema } from '../validation/userManagement.schema.js'

const router = express.Router()

router.use(authenticate, requireActiveAccount)

router.get('/me', getMe)

router.get('/my-children', authorize('parent'), cache(60), getMyChildren)

router.patch(
  '/me',
  upload.single('avatar'),
  validateUploadedFiles,
  withLock(
    (req) => `user:update:${req.user?._id || req.user?.userId || req.user?.id}`,
  ),
  clearCache('/api/v1/users'),
  updateMe,
)

router.get(
  '/',
  authorize('admin', 'supervisor'),
  validate(listUsersQuerySchema, 'query'),
  cache(60),
  listUsers,
)

router.post(
  '/add',
  authorize('admin'),
  upload.single('avatar'),
  validateUploadedFiles,
  validate(createUserSchema),
  withLock((req) => `user:create:${req.body.email}`),
  clearCache('/api/v1/users'),
  createUserByAdmin,
)

router.get(
  '/:id',
  authorize('admin', 'supervisor'),
  validate(objectIdSchema, 'params'),
  getUserById,
)

router.patch(
  '/:id',
  authorize('admin'),
  validate(objectIdSchema, 'params'),
  upload.single('avatar'),
  validateUploadedFiles,
  validate(updateUserSchema),
  withLock((req) => `user:update:${req.params.id}`),
  clearCache('/api/v1/users'),
  updateUserByAdmin,
)

router.post(
  '/:id/approve',
  authorize('admin'),
  validate(objectIdSchema, 'params'),
  withLock((req) => `user:approve:${req.params.id}`),
  clearCache('/api/v1/users'),
  approveUserAccount,
)

router.post(
  '/:id/unban',
  authorize('admin'),
  validate(objectIdSchema, 'params'),
  validate(unbanUserSchema),
  withLock((req) => `user:unban:${req.params.id}`),
  clearCache('/api/v1/users'),
  unbanUserAccount,
)

export default router
