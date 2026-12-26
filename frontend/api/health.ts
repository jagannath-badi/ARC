import type { ExtendedRequest, ExtendedResponse } from './_lib/http.js';
import { sendJson, setSecurityHeaders } from './_lib/http.js';
import { readServerProviderConfig } from './_lib/providers/config.js';
import { getRateLimitDeploymentStatus } from './_lib/security/rateLimit.js';

export default async function handler(_req: ExtendedRequest, res: ExtendedResponse, localWorkspace = false) {
  setSecurityHeaders(res);
  try {
    const rateLimitStatus = getRateLimitDeploymentStatus(localWorkspace === true);
    const inferenceReady = !rateLimitStatus.inferenceBlockedInCurrentRuntime;
    const httpStatus = inferenceReady ? 200 : 503;

    const providerConfig = readServerProviderConfig(process.env);
    sendJson(res, httpStatus, {
      status: inferenceReady ? 'healthy' : 'degraded',
      rate_limit_mode: rateLimitStatus.mode,
      distributed_rate_limit_ready: rateLimitStatus.distributedReady,
      inference_ready: inferenceReady,
      ...(inferenceReady ? {} : { release_blocker: rateLimitStatus.note }),
      channels: {
        text: {
          configured: providerConfig.text.configured,
          status: providerConfig.text.status,
          protocol: providerConfig.text.protocol,
          modelCount: providerConfig.text.configured ? 1 : 0,
        },
        vision: {
          configured: providerConfig.vision.configured,
          status: providerConfig.vision.status,
          protocol: providerConfig.vision.protocol,
          modelCount: providerConfig.vision.models.length,
        },
      },
    });
  } catch {
    sendJson(res, 500, {
      status: 'error',
      error: 'Health check failure',
    });
  }
}
