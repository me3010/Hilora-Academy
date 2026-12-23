import { check, sleep } from 'k6'
import http from 'k6/http'

const PORT = __ENV.PORT || '5000'
const PATH = __ENV.PATH || '/api/v1/health'
const BASE_URL = `http://localhost:${PORT}${PATH}`

export const options = {
  stages: [
    { duration: '30s', target: 100 },
    { duration: '30s', target: 300 },
    { duration: '45s', target: 700 },
    { duration: '1m', target: 1000 },
    { duration: '30s', target: 1200 },
    { duration: '30s', target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<1500'],
  },
}

export default function () {
  const res = http.get(BASE_URL, {
    tags: { endpoint: PATH },
  })

  const isOk = res.status === 200
  const isRateLimited = res.status === 429
  const isServerError = res.status >= 500 || res.status === 0

  check(res, {
    'status is 200': () => isOk,
    'status is 429 (rate limited)': () => isRateLimited,
    'no 5xx or connection drop': () => !isServerError,
  })

  sleep(1)
}
