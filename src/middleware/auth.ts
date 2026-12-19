import { type NextFunction, type Request, type Response } from 'express';

export interface AuthUser {
  uid: string;
  email?: string;
  name?: string;
  picture?: string;
}

export interface AuthRequest extends Request {
  user?: AuthUser;
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  _next: NextFunction,
) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: Missing token' });
    return;
  }
  // Legacy Firebase Auth middleware retired — cloud sync runs via Cloudflare Worker signed sessions
  res.status(401).json({ error: 'Unauthorized: Legacy Firebase auth disabled' });
};
