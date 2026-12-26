import { defineConfig, type Plugin, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import healthHandler from './api/health.js';
import chatHandler from './api/chat.js';
import analyzeHandler from './api/analyze.js';
import { sendJson } from './api/_lib/http.js';
import type { ExtendedRequest, ExtendedResponse } from './api/_lib/http.js';
import path from 'node:path';

function arcApiMiddleware(localWorkspace: boolean) {
  return async (req: ExtendedRequest, res: ExtendedResponse, next: () => void) => {
    if (!req.url || !req.url.startsWith('/api/')) {
      return next();
    }

    const urlPath = req.url.split('?')[0] || '';

    const extReq = req as ExtendedRequest;
    const extRes = res as ExtendedResponse;

    if (!extRes.status) {
      extRes.status = (code: number) => {
        extRes.statusCode = code;
        return extRes;
      };
    }
    if (!extRes.json) {
      extRes.json = (data: unknown) => {
        extRes.setHeader('Content-Type', 'application/json');
        extRes.end(JSON.stringify(data));
        return extRes;
      };
    }

    try {
      if (urlPath === '/api/health') {
        await healthHandler(extReq, extRes, localWorkspace);
        return;
      }
      if (urlPath === '/api/chat' || urlPath === '/api/chat/stream') {
        await chatHandler(extReq, extRes, { localWorkspace });
        return;
      }
      if (urlPath === '/api/analyze') {
        await analyzeHandler(extReq, extRes, { localWorkspace });
        return;
      }
      sendJson(extRes, 404, { detail: 'API route not found' });
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'API Route Middleware Error';
      extRes.statusCode = 500;
      extRes.setHeader('Content-Type', 'application/json');
      extRes.end(JSON.stringify({ status: 'error', error: errMsg }));
    }
  };
}

function arcApiPlugin(): Plugin {
  return {
    name: 'arc-api-routes',
    configureServer(server) {
      const host = server.config.server.host;
      const localWorkspace = host === undefined || host === false ||
        host === 'localhost' || host === '127.0.0.1' || host === '::1';
      if (localWorkspace) {
        const frontendDir = server.config.root;
        const rootEnv = loadEnv('', path.resolve(frontendDir, '..'), '');
        const frontendEnv = loadEnv('', frontendDir, '');
        for (const [key, value] of Object.entries({ ...frontendEnv, ...rootEnv })) {
          process.env[key] ??= value;
        }
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      server.middlewares.use(arcApiMiddleware(localWorkspace) as any);
    },
    configurePreviewServer(server) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      server.middlewares.use(arcApiMiddleware(false) as any);
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), arcApiPlugin()],
  server: {
    port: 5173,
    strictPort: true,
  },
});
