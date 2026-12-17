import { HTTP_STATUS } from '../config/constants.js'
import { AppError } from '../services/appError.js'

const notFoundHandler = (req, _, next) => {
  const error = new AppError(
    `Route not found: ${req.method} ${req.originalUrl}`,
    HTTP_STATUS.NOT_FOUND,
  )

  next(error)
}

export default notFoundHandler
