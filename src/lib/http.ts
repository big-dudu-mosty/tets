import { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";

import { AppError, isAppError } from "./errors";

export function asyncHandler<T extends Request>(
  handler: (req: T, res: Response, next: NextFunction) => Promise<unknown>,
) {
  return (req: T, res: Response, next: NextFunction) => {
    handler(req, res, next).catch(next);
  };
}

export function errorHandler(
  error: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
) {
  if (error instanceof ZodError) {
    return res.status(400).json({
      message: "Validation failed",
      issues: error.flatten(),
    });
  }

  if (isAppError(error)) {
    return res.status(error.statusCode).json({
      message: error.message,
      details: error.details,
    });
  }

  return res.status(500).json({
    message: "Internal server error",
  });
}

export function requireIdempotencyKey(headers: Request["headers"]) {
  const key = headers["idempotency-key"];

  if (typeof key !== "string" || key.trim().length === 0) {
    throw new AppError(400, "Idempotency-Key header is required");
  }

  return key.trim();
}
