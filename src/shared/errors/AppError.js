class AppError extends Error {
  // details: more fields for the response (e.g. the issues of a program that can't be published)
  constructor(code, httpStatus = 400, message = code, details = null) {
    super(message);

    this.details = details;
    this.name = 'AppError';
    this.code = code;
    this.httpStatus = httpStatus;

    Error.captureStackTrace(this, this.constructor);
  }
}

export default AppError;
