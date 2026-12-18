import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import compression from 'compression'
import cookieParser from 'cookie-parser'
import cors from 'cors'
import express from 'express'
import mongoSanitize from 'express-mongo-sanitize'
import { rateLimit } from 'express-rate-limit'
import helmet from 'helmet'
import hpp from 'hpp'
import YAML from 'yamljs'
import { corsOptions } from './config/corsOptions.js'
import errorHandler from './middlewares/errorHandler.middleware.js'
import notFoundHandler from './middlewares/notFoundHandler.middleware.js'
import router from './routes/index.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const app = express()
app.set('trust proxy', 1)

const openapiPath = path.resolve(__dirname, '..', 'openapi.yaml')
const openapiDocument = fs.existsSync(openapiPath)
  ? YAML.load(openapiPath)
  : null

const isLiveKitWebhookRequest = (req) =>
  req.originalUrl?.includes('/livekit/webhook') ||
  req.path?.includes('/livekit/webhook')

const apiRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 500,
  standardHeaders: true,
  skip: isLiveKitWebhookRequest,
})

const liveKitWebhookRateLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: 300,
  standardHeaders: true,
})

app.use(compression())
app.use(
  helmet({
    contentSecurityPolicy: true,
    crossOriginEmbedderPolicy: true,
  }),
)
app.use(
  ['/api/v1/livekit/webhook', '/livekit/webhook'],
  liveKitWebhookRateLimiter,
)
app.use(apiRateLimiter)
app.use(cors(corsOptions))
app.use(cookieParser())
app.use(
  express.json({
    limit: '18mb',
    type: ['application/json', 'application/webhook+json'],
    verify: (req, _res, buf) => {
      req.rawBody = buf
    },
  }),
)
app.use(express.urlencoded({ extended: true }))
app.use((req, _res, next) => {
  if (req.body && typeof req.body === 'object') {
    mongoSanitize.sanitize(req.body)
  }
  if (req.params && typeof req.params === 'object') {
    mongoSanitize.sanitize(req.params)
  }
  next()
})
app.use(hpp())

if (openapiDocument) {
  app.get('/openapi.yaml', (_req, res) => {
    res.type('text/yaml').sendFile(openapiPath)
  })

  app.get('/openapi.json', (_req, res) => {
    res.json(openapiDocument)
  })

  app.get('/api-docs', (_req, res) => {
    res.setHeader(
      'Content-Security-Policy',
      "default-src * 'unsafe-inline' 'unsafe-eval' data: blob:;",
    )
    res.type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Swagger UI</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5.17.14/swagger-ui.css" />
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5.17.14/swagger-ui-bundle.js"></script>
  <script src="https://unpkg.com/swagger-ui-dist@5.17.14/swagger-ui-standalone-preset.js"></script>
  <script>
    window.onload = () => {
      SwaggerUIBundle({
        url: "/openapi.json",
        dom_id: "#swagger-ui",
        presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
        layout: "StandaloneLayout",
      });
    };
  </script>
</body>
</html>`)
  })
}

app.use('/api/v1', router)
app.use(notFoundHandler)
app.use(errorHandler)

export default app
