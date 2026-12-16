import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApiApp } from './app.ts';

let cachedApp: ReturnType<typeof createApiApp> | null = null;

function getApiApp() {
  if (!cachedApp) {
    cachedApp = createApiApp();
  }
  return cachedApp;
}

function normalizeVercelRequestUrl(req: IncomingMessage, defaultPath?: string): void {
  const rawUrl = req.url || defaultPath || '/api';
  const parsed = new URL(rawUrl, 'http://localhost');
  const rewrittenPath = parsed.searchParams.get('__cbboss_path');

  if (rewrittenPath) {
    parsed.searchParams.delete('__cbboss_path');
    const cleanPath = rewrittenPath.startsWith('/api/')
      ? rewrittenPath
      : `/api/${rewrittenPath.replace(/^\/+/, '')}`;
    const qs = parsed.searchParams.toString();
    req.url = qs ? `${cleanPath}?${qs}` : cleanPath;
    return;
  }

  if (defaultPath && !parsed.pathname.startsWith('/api/')) {
    const qs = parsed.searchParams.toString();
    req.url = qs ? `${defaultPath}?${qs}` : defaultPath;
  }
}

export function createVercelHandler(defaultPath?: string) {
  const app = getApiApp();

  return function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    normalizeVercelRequestUrl(req, defaultPath);

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      const cleanup = () => {
        res.off('finish', done);
        res.off('close', done);
        res.off('error', fail);
      };

      res.once('finish', done);
      res.once('close', done);
      res.once('error', fail);
      app(req, res);
    });
  };
}
