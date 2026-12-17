import { HTTP_STATUS } from '../config/constants.js'
import { AppError } from '../services/appError.js'

const validate = (schema, property = 'body') => {
  return (req, _res, next) => {
    const isParamStringSchema =
      property === 'params' && schema?.type !== 'object'
    const objectToValidate = isParamStringSchema
      ? req.params?.id
      : req[property]

    const { value, error } = schema.validate(objectToValidate, {
      abortEarly: false,
      stripUnknown: true,
    })

    if (error) {
      const errorMessages = error.details.map((err) => err.message)
      const validationError = new AppError(
        errorMessages.join(', '),
        HTTP_STATUS.UNPROCESSABLE_ENTITY,
        {
          cause: error,
        },
      )
      return next(validationError)
    }

    if (property === 'query') {
      Object.defineProperty(req, 'query', {
        configurable: true,
        enumerable: true,
        writable: true,
        value: value || {},
      })
    } else if (property === 'params') {
      req.params = isParamStringSchema
        ? { ...req.params, id: value }
        : value || {}
    } else {
      req[property] = value
    }

    next()
  }
}

export default validate
