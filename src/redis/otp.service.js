import crypto from 'node:crypto'
import { HTTP_STATUS } from '../config/constants.js'
import environment from '../config/environment.js'
import { AppError } from '../services/appError.js'
import { createOtpSchema, verifyOtpSchema } from '../validation/auth.schema.js'

import redisClient from './redis.client.js'

const getEncryptionKey = () =>
  crypto
    .createHash('sha256')
    .update(`${environment.auth.jwtRefreshSecret}:hm-academy-otp-encryption`)
    .digest()

const hashOtp = (otp) => crypto.createHash('sha256').update(otp).digest('hex')

const encryptUserData = (userData) => {
  if (!userData) return null

  const iv = crypto.randomBytes(12)

  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv)

  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(userData), 'utf8'),
    cipher.final(),
  ])

  return {
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: encrypted.toString('base64'),
  }
}

const decryptUserData = (encryptedData) => {
  if (!encryptedData) return null

  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getEncryptionKey(),
      Buffer.from(encryptedData.iv, 'base64'),
    )

    decipher.setAuthTag(Buffer.from(encryptedData.tag, 'base64'))

    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(encryptedData.data, 'base64')),
      decipher.final(),
    ])

    return JSON.parse(decrypted.toString('utf8'))
  } catch {
    throw new AppError(
      'Unable to decrypt OTP registration data.',
      HTTP_STATUS.INTERNAL_ERROR,
    )
  }
}

export const generateSecureOtp = () =>
  crypto.randomInt(100000, 1000000).toString()

export const saveOtp = async (schemaPayload) => {
  const { value, error } = createOtpSchema.validate(schemaPayload)

  if (error) {
    throw new AppError(
      `OTP data validation failed: ${error.message}`,
      HTTP_STATUS.UNPROCESSABLE_ENTITY,
    )
  }

  if (!redisClient.isReady) {
    throw new AppError(
      'OTP service is temporarily unavailable.',
      HTTP_STATUS.SERVICE_UNAVAILABLE,
    )
  }

  const { email, otp, userData } = value

  const ttl = Number(environment.OTP_TTL)

  if (!Number.isInteger(ttl) || ttl < 60 || ttl > 1800) {
    throw new AppError(
      'Invalid OTP expiration configuration.',
      HTTP_STATUS.INTERNAL_ERROR,
    )
  }

  const data = JSON.stringify({
    otp: hashOtp(otp),
    attempts: 5,
    userData: encryptUserData(userData),
    createdAt: new Date().toISOString(),
  })

  await redisClient.setEx(`otp:${email}`, ttl, data)

  return true
}

export const verifyOtp = async (schemaPayload) => {
  const { value, error } = verifyOtpSchema.validate(schemaPayload)

  if (error) {
    throw new AppError(
      `OTP verification data is invalid: ${error.message}`,
      HTTP_STATUS.UNPROCESSABLE_ENTITY,
    )
  }

  if (!redisClient.isReady) {
    throw new AppError(
      'OTP service is temporarily unavailable.',
      HTTP_STATUS.SERVICE_UNAVAILABLE,
    )
  }

  const { email, otp } = value
  const key = `otp:${email}`

  const result = await redisClient.eval(
    `
      local current = redis.call('GET', KEYS[1])

      if not current then
        return {0}
      end

      local ok, data = pcall(cjson.decode, current)

      if not ok then
        redis.call('DEL', KEYS[1])
        return {-3}
      end

      local attempts = tonumber(data.attempts) or 0

      if attempts <= 0 then
        redis.call('DEL', KEYS[1])
        return {-2}
      end

      if data.otp ~= ARGV[1] then
        attempts = attempts - 1
        data.attempts = attempts

        if attempts <= 0 then
          redis.call('DEL', KEYS[1])
          return {-2}
        end

        local ttl = redis.call('TTL', KEYS[1])

        if ttl <= 0 then
          redis.call('DEL', KEYS[1])
          return {0}
        end

        redis.call(
          'SET',
          KEYS[1],
          cjson.encode(data),
          'EX',
          ttl
        )

        return {-1, attempts}
      end

      redis.call('DEL', KEYS[1])

      return {1, cjson.encode(data)}
    `,
    {
      keys: [key],
      arguments: [hashOtp(otp)],
    },
  )

  const status = Number(result?.[0])

  if (status === 0) {
    throw new AppError('OTP expired or not found.', HTTP_STATUS.BAD_REQUEST)
  }

  if (status === -1) {
    throw new AppError(
      `Invalid OTP. ${Number(result[1])} attempts remaining.`,
      HTTP_STATUS.FORBIDDEN,
    )
  }

  if (status === -2) {
    throw new AppError(
      'Maximum OTP attempts reached. Request a new code.',
      HTTP_STATUS.TOO_MANY_REQUESTS,
    )
  }

  if (status === -3) {
    throw new AppError(
      'Invalid OTP session data. Request a new code.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  if (status !== 1 || !result[1]) {
    throw new AppError('OTP verification failed.', HTTP_STATUS.INTERNAL_ERROR)
  }

  let data

  try {
    data = JSON.parse(result[1])
  } catch {
    throw new AppError('Invalid OTP data.', HTTP_STATUS.INTERNAL_ERROR)
  }

  return decryptUserData(data.userData)
}
