import { dispatchMessageEmails } from '../services/conversation.service.js'

import { sendEmail } from '../services/email.service.js'
import logger from '../services/logger.js'
import { createWorker } from './sync.worker.js'

const emailWorker = createWorker(
  'email-queue',
  async (job) => {
    if (job.name === 'dispatch-chat-message-email') {
      const result = await dispatchMessageEmails(job.data || {}, sendEmail)
      logger.info(
        `[Email Worker] Dispatched ${result.sentCount} unread chat emails for job ID: ${job.id}`,
      )
      return result
    }

    const { email, title, body, to, subject, html } = job.data || {}

    const recipient = to || email
    const mailSubject = subject || title
    const mailHtml =
      html ||
      `<div style="font-family: Arial; padding: 20px;"><h2>${title || ''}</h2><p>${body || ''}</p></div>`

    logger.info(
      `[Email Worker] Processing job ID: ${job.id} for recipient: ${recipient}`,
    )

    await sendEmail({ to: recipient, subject: mailSubject, html: mailHtml })

    logger.info(`[Email Worker] Email sent successfully for job ID: ${job.id}`)
  },
  { concurrency: 5 },
)

export default emailWorker
