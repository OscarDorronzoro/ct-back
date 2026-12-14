class AppError extends Error {
  code: string;

  httpStatus: number;

  // More fields for the response (e.g. the issues of a program that can't be published)
  details: Record<string, unknown> | null;

  constructor(
    code: string,
    httpStatus = 400,
    message = code,
    details: Record<string, unknown> | null = null,
  ) {
    super(message);

    this.details = details;
    this.name = 'AppError';
    this.code = code;
    this.httpStatus = httpStatus;

    Error.captureStackTrace(this, this.constructor);
  }
}

export default AppError;
