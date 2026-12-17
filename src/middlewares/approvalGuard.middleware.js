import { HTTP_STATUS } from '../config/constants.js'
import { User } from '../models/user.model.js'
import { AppError } from '../services/appError.js'

export const requireActiveAccount = async (req, _res, next) => {
  try {
    const userId = req.user?._id
    if (!userId) {
      return next(
        new AppError('Authentication required.', HTTP_STATUS.UNAUTHORIZED),
      )
    }

    const user = await User.findById(userId)
      .select('role status banReason bannedAt isVerified')
      .lean()
      .exec()

    if (!user) {
      return next(
        new AppError('Account no longer exists.', HTTP_STATUS.UNAUTHORIZED),
      )
    }

    if (user.status === 'banned') {
      const reasonSuffix = user.banReason ? ` Reason: ${user.banReason}` : ''
      return next(
        new AppError(
          `Your account is banned.${reasonSuffix}`,
          HTTP_STATUS.FORBIDDEN,
        ),
      )
    }

    if (user.status === 'suspended') {
      return next(
        new AppError(
          'Your account is temporarily suspended. Please contact administration.',
          HTTP_STATUS.FORBIDDEN,
        ),
      )
    }

    if (user.status === 'pending_approval') {
      return next(
        new AppError(
          'Your account is pending admin approval.',
          HTTP_STATUS.FORBIDDEN,
        ),
      )
    }

    req.currentUser = user
    return next()
  } catch (error) {
    return next(
      new AppError(
        'Failed to verify account status.',
        HTTP_STATUS.INTERNAL_ERROR,
        { cause: error },
      ),
    )
  }
}
