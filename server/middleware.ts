import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { HttpError, type AuthContext } from './lib/auth-types.ts';
import { GeminiUnavailableError } from './lib/gemini.ts';
import { getStore } from './lib/store.ts';

export interface AuthedRequest extends Request {
  auth: AuthContext;
}

export function extractBearer(req: Request): string {
  const header = req.headers.authorization ?? '';
  if (!header.toLowerCase().startsWith('bearer ')) return '';
  return header.slice(7).trim();
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const token = extractBearer(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }
    const auth = await getStore().verifyBearerToken(token);
    if (!auth) {
      res.status(401).json({ error: 'Your session is invalid or has expired. Please sign in again.' });
      return;
    }
    (req as AuthedRequest).auth = auth;
    next();
  } catch (err) {
    next(err);
  }
}

export function asyncHandler(
  fn: (req: AuthedRequest, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req as AuthedRequest, res, next)).catch(next);
  };
}

export function getRequestOrigin(req: Request): string {
  const proto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim() || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim() || req.get('host') || 'localhost:3000';
  return `${proto}://${host}`;
}

export function safeDownloadHeaderName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._\-\s]/g, '_').replace(/\s+/g, '_').slice(0, 120) || 'download';
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof ZodError) {
    const first = err.issues[0];
    res.status(400).json({ error: first?.message || 'Invalid request data.' });
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof GeminiUnavailableError) {
    res.status(err.statusCode).json({ error: err.message, geminiUnavailable: true, code: err.code });
    return;
  }
  const multerErr = err as { code?: string; message?: string } | null;
  if (multerErr?.code === 'LIMIT_FILE_SIZE') {
    res.status(413).json({ error: 'File exceeds the 25 MB upload limit.' });
    return;
  }
  res.status(500).json({ error: 'An unexpected server error occurred. Please try again.' });
}
