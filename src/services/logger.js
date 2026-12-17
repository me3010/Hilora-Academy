import pino from 'pino'
import environment from '../config/environment.js'

const logger = pino({
  level: environment.logLevel || 'info',
  redact: {
    paths: [
      'password',
      '*.password',
      'token',
      '*.token',
      'authorization',
      '*.authorization',
    ],
    remove: true,
  },
  base: {
    env: environment.nodeEnv,
    service: 'health_app',
  },
  serializers: {
    err: (error) => {
      if (error instanceof Error) {
        return {
          type: error.name,
          message: error.message,
          stack: error.stack,
          statusCode: error.statusCode,
          isOperational: error.isOperational,
        }
      }

      return pino.stdSerializers.err(error)
    },
  },
  transport: environment.isDevelopment
    ? {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:yyyy-mm-dd HH:MM:ss',
          ignore: 'pid,hostname,env,service',
        },
      }
    : undefined,
})

export default logger
