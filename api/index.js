import app from '../src/app.js'
import { connectDatabase } from '../src/db/db.js'
import { connectRedis } from '../src/redis/redis.client.js'

let connectionPromise
const initConnections = () => {
  if (!connectionPromise) {
    connectionPromise = Promise.all([connectDatabase(), connectRedis()]).catch(
      (error) => {
        connectionPromise = undefined
        throw error
      },
    )
  }
  return connectionPromise
}

export default async function handler(req, res) {
  try {
    await initConnections()
    return app(req, res)
  } catch (error) {
    return res.status(503).json({
      status: 'error',
      message: 'Service dependencies are unavailable.',
    })
  }
}
