export const ApiResponse = (message = 'Success', data = null, meta = null) => {
  const response = {
    success: true,
    message,
  }

  const isValidData =
    data !== null &&
    data !== undefined &&
    data !== '' &&
    (typeof data !== 'object' || Object.keys(data).length > 0)

  if (isValidData) {
    response.data = data
  }

  if (meta) {
    response.meta = meta
  }

  return response
}
