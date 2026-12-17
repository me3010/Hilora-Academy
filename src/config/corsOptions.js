import { AppError } from '../services/appError.js'
import { HTTP_STATUS } from './constants.js'
import environment from './environment.js'

const configuredOrigins = environment.isProduction
  ? environment.prodAllowedOrigins
  : environment.devAllowedOrigins

const normalizeOrigin = (value) => {
  try {
    const url = new URL(value.trim())

    if (!['http:', 'https:'].includes(url.protocol)) {
      throw new Error('Unsupported protocol.')
    }

    if (
      environment.isProduction &&
      url.protocol !== 'https:' &&
      !['localhost', '127.0.0.1'].includes(url.hostname)
    ) {
      throw new Error('Production origins must use HTTPS.')
    }

    if (
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      url.username ||
      url.password
    ) {
      throw new Error('Origin must not contain a path or credentials.')
    }

    return url.origin
  } catch (error) {
    throw new Error(
      `Invalid configured CORS origin "${value}": ${error.message}`,
    )
  }
}

const allowedOrigins = new Set(configuredOrigins.map(normalizeOrigin))

if (environment.isProduction && allowedOrigins.size === 0) {
  throw new Error('At least one trusted HTTPS production origin is required.')
}

export const corsOptions = Object.freeze({
  origin: (origin, callback) => {
    if (!origin) {
      return callback(null, true)
    }

    let normalizedRequestOrigin

    try {
      normalizedRequestOrigin = normalizeOrigin(origin)
    } catch {
      return callback(
        new AppError('Invalid request origin.', HTTP_STATUS.FORBIDDEN),
        false,
      )
    }

    if (allowedOrigins.has(normalizedRequestOrigin)) {
      return callback(null, true)
    }

    return callback(
      new AppError('Origin is not allowed by CORS.', HTTP_STATUS.FORBIDDEN),
      false,
    )
  },

  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],

  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'Idempotency-Key',
    'X-LiveKit-Signature',
    'X-Requested-With',
  ],

  credentials: true,
  optionsSuccessStatus: HTTP_STATUS.OK,
  maxAge: environment.corsMaxAge,
})
