import { HTTP_STATUS } from '../config/constants.js'
import { AppError } from '../services/appError.js'

export {
  detectExternalContact,
  normalizeModerationText,
} from '../services/moderationRules.js'

import { detectExternalContact } from '../services/moderationRules.js'

export const inspectMessageContent = (req, _res, next) => {
  const candidateText =
    req.body?.body ||
    req.body?.content ||
    req.body?.text ||
    req.body?.transcript ||
    ''

  const scanResult = detectExternalContact(candidateText)
  req.moderationScan = scanResult

  if (scanResult.flagged && req.body?.strictBlock) {
    return next(
      new AppError(
        'External contact sharing, phone numbers, SMS/SNS, or social media platforms are strictly prohibited. Your account/session will be banned and removed from groups.',
        HTTP_STATUS.FORBIDDEN,
      ),
    )
  }

  return next()
}
