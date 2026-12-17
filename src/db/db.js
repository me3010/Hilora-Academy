import mongoose from 'mongoose'
import environment from '../config/environment.js'
import logger from '../services/logger.js'

const mongooseOptions = {
  serverSelectionTimeoutMS: 5000,
  socketTimeoutMS: 45000,
}

mongoose.connection.on('error', (error) => {
  logger.error({ message: 'MongoDB connection error', error })
})

mongoose.connection.on('connected', () => {
  logger.info(`MongoDB connected successfully: ${mongoose.connection.host}`)
})

mongoose.connection.on('disconnected', () => {
  logger.warn(
    'MongoDB connection lost. Mongoose will attempt to auto-reconnect...',
  )
})

export const connectDatabase = async () => {
  if (mongoose.connection.readyState >= 1) {
    return
  }

  try {
    await mongoose.connect(environment.mongodbUrl, mongooseOptions)
  } catch (error) {
    logger.error({ message: 'MongoDB initial connection failed', error })
    throw error
  }
}

export const disconnectDatabase = async () => {
  if (mongoose.connection.readyState === 0) {
    return
  }

  try {
    await mongoose.disconnect()
    logger.info('MongoDB disconnected gracefully.')
  } catch (error) {
    logger.error({ message: 'MongoDB disconnection failed', error })
  }
}
