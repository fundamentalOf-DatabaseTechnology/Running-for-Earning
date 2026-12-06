import type { ErrorRequestHandler, RequestHandler } from 'express';

export type FieldErrors = Record<string, string>;

/**
 * An expected API error. Serialized as the handoff §0 envelope:
 * { "error": message, "code": CODE, "fields"?: {...}, ...extra }
 */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export function validationError(fields: FieldErrors, message = 'Some fields are invalid.'): HttpError {
  return new HttpError(400, 'VALIDATION_ERROR', message, { fields });
}

export function unauthenticated(): HttpError {
  return new HttpError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
}

export function sendError(res: Parameters<RequestHandler>[1], err: HttpError): void {
  res.status(err.status).json({ error: err.message, code: err.code, ...err.extra });
}

export const notFoundHandler: RequestHandler = (_req, res) => {
  res.status(404).json({ error: 'Not found.', code: 'NOT_FOUND' });
};

/** Global JSON error handler: never leaks stacks or HTML (Doc §8). */
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (res.headersSent) return;
  if (err instanceof HttpError) {
    sendError(res, err);
    return;
  }
  const e = err as { type?: string; status?: number };
  if (e?.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Request body is not valid JSON.', code: 'MALFORMED_JSON' });
    return;
  }
  if (e?.type === 'entity.too.large') {
    res.status(413).json({ error: 'Request body is too large.', code: 'PAYLOAD_TOO_LARGE' });
    return;
  }
  if (e?.type === 'encoding.unsupported' || e?.type === 'charset.unsupported') {
    res.status(415).json({ error: 'Unsupported request encoding.', code: 'UNSUPPORTED_MEDIA_TYPE' });
    return;
  }
  console.error('[api] unhandled error:', err);
  res.status(500).json({ error: 'Something went wrong. Please try again.', code: 'INTERNAL_ERROR' });
};
