import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import process from 'node:process';

export const REQUEST_TIMEOUT_MS = 20000;
export const DEFAULT_ORGANISING_SECRETARY_CC = 'org.secy.cp@srmist.edu.in';

export function getConfiguredEmailCcAddress(): string {
  const configured = (process.env.EMAIL_CC_ADDRESS || DEFAULT_ORGANISING_SECRETARY_CC).trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(configured)
    ? configured
    : DEFAULT_ORGANISING_SECRETARY_CC;
}

export function resolveEmailCcRecipient(primaryRecipient: string): string | null {
  const ccAddress = getConfiguredEmailCcAddress();
  if (!ccAddress) return null;
  if (primaryRecipient.trim().toLowerCase() === ccAddress.toLowerCase()) {
    return null;
  }
  return ccAddress;
}

export interface FirebaseAppletConfig {
  projectId: string;
  apiKey: string;
  firestoreDatabaseId: string;
}

const FALLBACK_PUBLIC_FIREBASE_CONFIG: FirebaseAppletConfig = {
  projectId: 'gen-lang-client-0139223282',
  apiKey: 'AIzaSyCSDgYedovE6H_AwRMnZtOzUB6b0lS8d7U',
  firestoreDatabaseId: 'ai-studio-aipoweredinnovat-c4cbd29e-f0bf-43c3-b660-e5c2b8bf5afc',
};

let cachedFirebaseConfig: FirebaseAppletConfig | null = null;

export function getFirebaseAppletConfig(): FirebaseAppletConfig {
  if (cachedFirebaseConfig) {
    return cachedFirebaseConfig;
  }

  const envProjectId = (process.env.FIREBASE_PROJECT_ID || '').trim();
  const envApiKey = (process.env.FIREBASE_API_KEY || '').trim();
  const envDbId = (process.env.FIRESTORE_DATABASE_ID || '').trim();

  if (envProjectId && envApiKey && envDbId) {
    cachedFirebaseConfig = {
      projectId: envProjectId,
      apiKey: envApiKey,
      firestoreDatabaseId: envDbId,
    };
    return cachedFirebaseConfig;
  }

  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<FirebaseAppletConfig>;

    if (parsed.projectId && parsed.apiKey && parsed.firestoreDatabaseId) {
      cachedFirebaseConfig = {
        projectId: parsed.projectId,
        apiKey: parsed.apiKey,
        firestoreDatabaseId: parsed.firestoreDatabaseId,
      };
      return cachedFirebaseConfig;
    }
  } catch {
    // Fallback below if config file is omitted from serverless bundle
  }

  cachedFirebaseConfig = FALLBACK_PUBLIC_FIREBASE_CONFIG;
  return cachedFirebaseConfig;
}

export function getAllowedOrigins(req: IncomingMessage): Set<string> {
  const allowed = new Set<string>();

  const host = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
  if (host) {
    const isLocalHost =
      host.startsWith('localhost:') ||
      host.startsWith('127.0.0.1:') ||
      host === 'localhost' ||
      host === '127.0.0.1';
    allowed.add(`${isLocalHost ? 'http' : 'https'}://${host}`);
  }

  const envCandidates = [
    process.env.APP_URL,
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '',
    process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : '',
    ...(process.env.ALLOWED_ORIGINS || '').split(','),
  ];

  for (const candidate of envCandidates) {
    const trimmed = (candidate || '').trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      allowed.add(parsed.origin);
    } catch {
      // Ignore malformed optional origin entries
    }
  }

  return allowed;
}

export function applyRestrictedCors(req: IncomingMessage, res: ServerResponse): boolean {
  const requestOriginHeader =
    typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';

  if (!requestOriginHeader) {
    return true;
  }

  const allowedOrigins = getAllowedOrigins(req);
  if (!allowedOrigins.has(requestOriginHeader)) {
    return false;
  }

  res.setHeader('Access-Control-Allow-Origin', requestOriginHeader);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  return true;
}

export function sendJson(res: ServerResponse, statusCode: number, body: Record<string, unknown>): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(body));
}

export function getAppsScriptConfig(): {
  ok: true;
  url: string;
  secret: string;
} | {
  ok: false;
  error: string;
} {
  const appsScriptUrl = (process.env.GOOGLE_APPS_SCRIPT_URL || '').trim();
  const appsScriptSecret = (process.env.GOOGLE_APPS_SCRIPT_SECRET || '').trim();

  if (!appsScriptUrl || !appsScriptSecret) {
    return {
      ok: false,
      error: 'Email service configuration is missing on the server.',
    };
  }

  try {
    const validatedUrl = new URL(appsScriptUrl);
    if (validatedUrl.protocol !== 'https:') {
      return {
        ok: false,
        error: 'Email service endpoint configuration is invalid.',
      };
    }
    return {
      ok: true,
      url: validatedUrl.toString(),
      secret: appsScriptSecret,
    };
  } catch {
    return {
      ok: false,
      error: 'Email service endpoint configuration is invalid.',
    };
  }
}

export function sanitizeErrorMessage(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : fallback;
  const trimmed = (raw || fallback).trim();
  if (!trimmed) return fallback;
  // Never echo secrets or overly long internal blobs
  const secret = (process.env.GOOGLE_APPS_SCRIPT_SECRET || '').trim();
  const url = (process.env.GOOGLE_APPS_SCRIPT_URL || '').trim();
  let safe = trimmed;
  if (secret && safe.includes(secret)) {
    safe = safe.split(secret).join('[REDACTED]');
  }
  if (url && safe.includes(url)) {
    safe = safe.split(url).join('[REDACTED_URL]');
  }
  return safe.slice(0, 400);
}

/**
 * Single clearly documented source of truth for the expected Google Apps Script
 * Web App version deployed behind Vercel `/api/email/*`.
 * Can be overridden in server environments via `EXPECTED_APPS_SCRIPT_VERSION`.
 */
export const DEFAULT_EXPECTED_APPS_SCRIPT_VERSION = '2027.6-instance-idempotency';

export function getExpectedAppsScriptVersion(): string {
  const configured = (process.env.EXPECTED_APPS_SCRIPT_VERSION || '').trim();
  return configured || DEFAULT_EXPECTED_APPS_SCRIPT_VERSION;
}

/**
 * Returns a redacted representation of the configured Apps Script endpoint URL,
 * never exposing deployment IDs, query tokens, or secret values.
 */
export function describeAppsScriptEndpointSafely(rawUrl?: string | null): string {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) {
    return 'Not configured (GOOGLE_APPS_SCRIPT_URL unset)';
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      return `Invalid protocol (${parsed.protocol}) [REDACTED]`;
    }
    if (parsed.hostname === 'script.google.com') {
      const hasExecSuffix = parsed.pathname.endsWith('/exec');
      return hasExecSuffix
        ? 'https://script.google.com/macros/s/[REDACTED]/exec'
        : 'https://script.google.com/[REDACTED]';
    }
    return `${parsed.origin}/[REDACTED]`;
  } catch {
    return 'Invalid endpoint URL [REDACTED]';
  }
}

export function extractAppsScriptFixtureVersion(source: string): string | null {
  if (!source || typeof source !== 'string') return null;
  const match = source.match(/\b(?:var|let|const)\s+SCRIPT_VERSION\s*=\s*(['"])([^'"]+)\1/);
  return match && match[2].trim() ? match[2].trim() : null;
}

export type AppsScriptLiveVersionStatus = 'MATCH' | 'LIVE VERSION MISMATCH' | 'UNKNOWN';
export type AppsScriptFixtureVersionStatus = 'MATCH' | 'FIXTURE MISMATCH' | 'UNKNOWN';
export type AppsScriptVersionDiagnosticStatus =
  | 'MATCH'
  | 'FIXTURE MISMATCH'
  | 'LIVE VERSION MISMATCH'
  | 'UNKNOWN';

export interface AppsScriptVersionDiagnosticReport {
  configuredEndpoint: string;
  expectedVersion: string;
  liveVersion: string | null;
  fixtureVersion: string | null;
  liveStatus: AppsScriptLiveVersionStatus;
  fixtureStatus: AppsScriptFixtureVersionStatus;
  status: AppsScriptVersionDiagnosticStatus;
  diagnosticScope: 'live_and_fixture' | 'live_only' | 'fixture_only' | 'none';
  summary: string;
}

export function diagnoseAppsScriptVersion(params: {
  configuredUrl?: string | null;
  liveVersion?: string | null;
  fixtureVersion?: string | null;
  expectedVersion?: string | null;
}): AppsScriptVersionDiagnosticReport {
  const configuredEndpoint = describeAppsScriptEndpointSafely(
    params.configuredUrl !== undefined ? params.configuredUrl : process.env.GOOGLE_APPS_SCRIPT_URL
  );
  const expectedVersion =
    (typeof params.expectedVersion === 'string' && params.expectedVersion.trim()) ||
    getExpectedAppsScriptVersion();
  const liveVersion =
    typeof params.liveVersion === 'string' && params.liveVersion.trim()
      ? params.liveVersion.trim()
      : null;
  const fixtureVersion =
    typeof params.fixtureVersion === 'string' && params.fixtureVersion.trim()
      ? params.fixtureVersion.trim()
      : null;

  const liveStatus: AppsScriptLiveVersionStatus = !liveVersion
    ? 'UNKNOWN'
    : liveVersion === expectedVersion
    ? 'MATCH'
    : 'LIVE VERSION MISMATCH';

  const fixtureStatus: AppsScriptFixtureVersionStatus = !fixtureVersion
    ? 'UNKNOWN'
    : fixtureVersion === expectedVersion
    ? 'MATCH'
    : 'FIXTURE MISMATCH';

  const diagnosticScope: AppsScriptVersionDiagnosticReport['diagnosticScope'] =
    liveVersion && fixtureVersion
      ? 'live_and_fixture'
      : liveVersion
      ? 'live_only'
      : fixtureVersion
      ? 'fixture_only'
      : 'none';

  // Never report MATCH unless liveVersion was actually retrieved and equals expectedVersion
  // (and any inspected fixture also matches expectedVersion).
  let status: AppsScriptVersionDiagnosticStatus;
  if (liveStatus === 'LIVE VERSION MISMATCH') {
    status = 'LIVE VERSION MISMATCH';
  } else if (fixtureStatus === 'FIXTURE MISMATCH') {
    status = 'FIXTURE MISMATCH';
  } else if (liveStatus === 'MATCH') {
    status = 'MATCH';
  } else {
    status = 'UNKNOWN';
  }

  let summary: string;
  if (status === 'LIVE VERSION MISMATCH') {
    summary = `Deployed Apps Script version "${liveVersion}" differs from expected version "${expectedVersion}".`;
  } else if (status === 'FIXTURE MISMATCH') {
    summary = `Repository fixture version "${fixtureVersion}" differs from expected version "${expectedVersion}"${
      liveVersion ? ` (live version: "${liveVersion}")` : ' (live version not retrieved)'
    }.`;
  } else if (status === 'MATCH') {
    summary = `Live Apps Script version "${liveVersion}" matches expected version "${expectedVersion}".`;
  } else {
    summary = fixtureVersion
      ? `Live Apps Script version could not be retrieved (UNKNOWN); repository fixture is "${fixtureVersion}" vs expected "${expectedVersion}".`
      : `Apps Script version could not be retrieved or identified (expected "${expectedVersion}").`;
  }

  return {
    configuredEndpoint,
    expectedVersion,
    liveVersion,
    fixtureVersion,
    liveStatus,
    fixtureStatus,
    status,
    diagnosticScope,
    summary,
  };
}

