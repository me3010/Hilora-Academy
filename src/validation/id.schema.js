import Joi from 'joi'

const objectIdSchema = Joi.string().hex().length(24).required().messages({
  'string.hex': 'ID must contain hexadecimal characters only',
  'string.length': 'ID must be exactly 24 characters',
  'any.required': 'ID is required',
})

export default objectIdSchema
