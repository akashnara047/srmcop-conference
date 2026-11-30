import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import vm from 'node:vm';

import sendEmailHandler from '../api/email/send.ts';
import allocationEmailHandler from '../api/email/allocation.ts';
import healthEmailHandler from '../api/email/health.ts';
import { clearGoogleCertCacheForTests } from '../api/_lib/firebaseServerVerify.ts';
import {
  describeAppsScriptEndpointSafely,
  diagnoseAppsScriptVersion,
  extractAppsScriptFixtureVersion,
  getExpectedAppsScriptVersion,
  getFirebaseAppletConfig,
} from '../api/_lib/emailConfig.ts';
import {
  buildAbstractAcceptedEventId,
  buildAbstractSubmittedEventId,
  buildAllocationEmailEventIdCanonical,
  buildRegistrationConfirmedEventId,
  buildRegistrationReceivedEventId,
  generateAbstractInstanceId,
  generateAllocationInstanceId,
  generateRegistrationInstanceId,
} from '../src/lib/eventIdentity.ts';
import { classifyEmailSendApiResponse } from '../src/lib/emailService.ts';
import {
  buildAllocationEmailEventId,
  classifyAllocationEmailApiResponse,
  sendOfficialPresentationAllocationEmail,
} from '../src/lib/allocationEmailService.ts';
import { buildAllocationEmailTrackingPatch } from '../src/lib/presentationAllocationService.ts';
import {
  formatAllocationModalEmailDescription,
  isEmailLogMatchingRecord,
  normalizeAdminEmailLogStatus,
  resolveAbstractEmailView,
  resolveAcceptanceDispatchFeedback,
  resolveAllocationModalEmailState,
  resolveConsolidatedAcceptanceCommStatus,
  resolveRegistrationEmailView,
} from '../src/lib/emailStatusUi.ts';

const CODE_GS_PATH = path.resolve(process.cwd(), 'docs/google-apps-script/Code.gs');
const CODE_GS_SOURCE = fs.readFileSync(CODE_GS_PATH, 'utf8');
const FIXTURE_CODE_GS_VERSION = extractAppsScriptFixtureVersion(CODE_GS_SOURCE);
const EXPECTED_APPS_SCRIPT_VERSION = getExpectedAppsScriptVersion();
const INITIAL_ENV_APPS_SCRIPT_URL = process.env.GOOGLE_APPS_SCRIPT_URL;
const ADMIN_PORTAL_SOURCE = fs.readFileSync(
  path.resolve(process.cwd(), 'src/components/AdminPortal.tsx'),
  'utf8'
);
const ALLOCATION_EMAIL_SERVICE_SOURCE = fs.readFileSync(
  path.resolve(process.cwd(), 'src/lib/allocationEmailService.ts'),
  'utf8'
);
const ALLOCATION_API_SOURCE = fs.readFileSync(
  path.resolve(process.cwd(), 'api/email/allocation.ts'),
  'utf8'
);
const VALID_PDF_BASE64 = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF',
  'utf8'
).toString('base64');

const { projectId } = getFirebaseAppletConfig();

const rsaKeys = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

function base64Url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function signFirebaseJwt(email: string, uid = 'admin-uid-1'): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', kid: 'phase3-test-kid', typ: 'JWT' }));
  const payload = base64Url(
    JSON.stringify({
      aud: projectId,
      iss: `https://securetoken.google.com/${projectId}`,
      sub: uid,
      email,
      iat: nowSec - 10,
      exp: nowSec + 3600,
    })
  );
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  signer.end();
  const sig = base64Url(signer.sign(rsaKeys.privateKey));
  return `${header}.${payload}.${sig}`;
}

function toFirestoreValue(val: unknown): Record<string, unknown> {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => toFirestoreValue(item)) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function toFirestoreDocumentResponse(
  collection: string,
  docId: string,
  data: Record<string, unknown>
): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) fields[k] = toFirestoreValue(v);
  }
  return {
    name: `projects/${projectId}/databases/(default)/documents/${collection}/${docId}`,
    fields,
  };
}

interface AppsScriptHarness {
  invoke: (body: Record<string, unknown>) => Record<string, unknown>;
  sentMails: Array<{
    recipient: string;
    subject: string;
    body: string;
    options: Record<string, unknown>;
  }>;
  propsStore: Map<string, string>;
  cacheStore: Map<string, string>;
  setFailNextMailApp: (errMsg: string | null) => void;
}

function createAppsScriptHarness(): AppsScriptHarness {
  const propsStore = new Map<string, string>([
    ['VERCEL_EMAIL_SECRET', 'phase3-test-secret'],
    ['EMAIL_CC_ADDRESS', 'org.secy.cp@srmist.edu.in'],
  ]);
  const cacheStore = new Map<string, string>();
  const sentMails: Array<{
    recipient: string;
    subject: string;
    body: string;
    options: Record<string, unknown>;
  }> = [];
  let failNextMailApp: string | null = null;

  const sandbox: Record<string, unknown> = {
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k: string) => (propsStore.has(k) ? propsStore.get(k)! : null),
        setProperty: (k: string, v: string) => {
          propsStore.set(k, String(v));
        },
        deleteProperty: (k: string) => {
          propsStore.delete(k);
        },
        getProperties: () => Object.fromEntries(propsStore.entries()),
      }),
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k: string) => (cacheStore.has(k) ? cacheStore.get(k)! : null),
        put: (k: string, v: string) => {
          cacheStore.set(k, String(v));
        },
        remove: (k: string) => {
          cacheStore.delete(k);
        },
      }),
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => true,
        waitLock: () => undefined,
        releaseLock: () => undefined,
      }),
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      computeDigest: (_alg: string, input: string) =>
        Array.from(crypto.createHash('sha256').update(input, 'utf8').digest(), (b) =>
          b > 127 ? b - 256 : b
        ),
      base64Decode: (b64: string) => Array.from(Buffer.from(b64, 'base64')),
      newBlob: (bytes: number[], mimeType: string, name: string) => {
        const buf = Buffer.from(bytes);
        return {
          _bytes: buf,
          getBytes: () => Array.from(buf),
          getDataAsString: () => buf.toString('utf8'),
          getContentType: () => mimeType,
          getName: () => name,
        };
      },
    },
    MailApp: {
      getRemainingDailyQuota: () => 1400,
      sendEmail: (recipient: string, subject: string, body: string, options: Record<string, unknown>) => {
        if (failNextMailApp) {
          const msg = failNextMailApp;
          failNextMailApp = null;
          throw new Error(msg);
        }
        sentMails.push({ recipient, subject, body, options: options || {} });
      },
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (text: string) => ({
        _text: text,
        setMimeType() {
          return this;
        },
        getContent() {
          return this._text;
        },
      }),
    },
    Logger: { log: () => undefined },
  };

  vm.runInNewContext(CODE_GS_SOURCE, sandbox);
  const doPost = sandbox.doPost as (e: { postData: { contents: string } }) => {
    getContent: () => string;
  };

  return {
    invoke: (body: Record<string, unknown>) => {
      const output = doPost({ postData: { contents: JSON.stringify(body) } });
      return JSON.parse(output.getContent()) as Record<string, unknown>;
    },
    sentMails,
    propsStore,
    cacheStore,
    setFailNextMailApp: (msg: string | null) => {
      failNextMailApp = msg;
    },
  };
}

interface MockEnvHandle {
  harness: AppsScriptHarness;
  firestore: {
    registrations: Map<string, Record<string, unknown>>;
    abstractSubmissions: Map<string, Record<string, unknown>>;
    emailLogs: Map<string, Record<string, unknown>>;
  };
  appsScriptRequests: Array<Record<string, unknown>>;
  overrideAppsScriptResponse: (fn: ((payload: Record<string, unknown>) => unknown) | null) => void;
  restore: () => void;
}

function setupMockServerEnvironment(): MockEnvHandle {
  const prevFetch = globalThis.fetch;
  const prevUrl = process.env.GOOGLE_APPS_SCRIPT_URL;
  const prevSecret = process.env.GOOGLE_APPS_SCRIPT_SECRET;
  const prevCc = process.env.EMAIL_CC_ADDRESS;

  process.env.GOOGLE_APPS_SCRIPT_URL = 'https://script.google.com/macros/s/test-phase3-exec/exec';
  process.env.GOOGLE_APPS_SCRIPT_SECRET = 'phase3-test-secret';
  process.env.EMAIL_CC_ADDRESS = 'org.secy.cp@srmist.edu.in';
  clearGoogleCertCacheForTests();

  const harness = createAppsScriptHarness();
  const firestore = {
    registrations: new Map<string, Record<string, unknown>>(),
    abstractSubmissions: new Map<string, Record<string, unknown>>(),
    emailLogs: new Map<string, Record<string, unknown>>(),
  };
  const appsScriptRequests: Array<Record<string, unknown>> = [];
  let customAppsScriptResponder: ((payload: Record<string, unknown>) => unknown) | null = null;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url.includes('robot/v1/metadata/x509/securetoken')) {
      return new Response(JSON.stringify({ 'phase3-test-kid': rsaKeys.publicKey }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'max-age=3600' },
      });
    }

    if (url.startsWith('https://firestore.googleapis.com/')) {
      const match = url.match(/\/documents\/([^/]+)\/([^?]+)/);
      if (!match) {
        return new Response(JSON.stringify({ error: { message: 'Not found' } }), { status: 404 });
      }
      const collection = decodeURIComponent(match[1]) as keyof typeof firestore;
      const docId = decodeURIComponent(match[2]);
      const store = firestore[collection];
      const record = store?.get(docId);
      if (!record) {
        return new Response(JSON.stringify({ error: { status: 'NOT_FOUND' } }), { status: 404 });
      }
      return new Response(JSON.stringify(toFirestoreDocumentResponse(collection, docId, record)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    if (url === process.env.GOOGLE_APPS_SCRIPT_URL) {
      const payload = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      appsScriptRequests.push(payload);
      const responsePayload = customAppsScriptResponder
        ? customAppsScriptResponder(payload)
        : harness.invoke(payload);
      return new Response(JSON.stringify(responsePayload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    throw new Error(`Unexpected fetch URL in test: ${url}`);
  }) as typeof fetch;

  return {
    harness,
    firestore,
    appsScriptRequests,
    overrideAppsScriptResponse: (fn) => {
      customAppsScriptResponder = fn;
    },
    restore: () => {
      globalThis.fetch = prevFetch;
      if (prevUrl === undefined) delete process.env.GOOGLE_APPS_SCRIPT_URL;
      else process.env.GOOGLE_APPS_SCRIPT_URL = prevUrl;
      if (prevSecret === undefined) delete process.env.GOOGLE_APPS_SCRIPT_SECRET;
      else process.env.GOOGLE_APPS_SCRIPT_SECRET = prevSecret;
      if (prevCc === undefined) delete process.env.EMAIL_CC_ADDRESS;
      else process.env.EMAIL_CC_ADDRESS = prevCc;
      clearGoogleCertCacheForTests();
    },
  };
}

async function callApiHandler(
  handlerFn: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
  options: {
    method?: string;
    body?: Record<string, unknown>;
    bearerToken?: string;
  }
): Promise<{ statusCode: number; body: Record<string, unknown> }> {
  const reqEmitter = new EventEmitter() as IncomingMessage & { body?: unknown };
  reqEmitter.method = options.method || 'POST';
  reqEmitter.headers = {
    host: 'srmcon2027.vercel.app',
    'content-type': 'application/json',
    ...(options.bearerToken ? { authorization: `Bearer ${options.bearerToken}` } : {}),
  };
  reqEmitter.body = options.body;
  reqEmitter.pause = () => reqEmitter;

  const headers = new Map<string, string>();
  let rawEnd = '';
  const resMock = {
    statusCode: 200,
    setHeader: (name: string, value: string) => {
      headers.set(name.toLowerCase(), value);
    },
    end: (chunk?: string | Buffer) => {
      if (chunk) rawEnd += chunk.toString();
    },
  } as unknown as ServerResponse;

  await handlerFn(reqEmitter, resMock);
  const parsed = rawEnd ? (JSON.parse(rawEnd) as Record<string, unknown>) : {};
  return { statusCode: resMock.statusCode, body: parsed };
}

test('Phase 3 Integration – 1 & 2: New registration instance creation, Received & Confirmation + PDF email dispatch via /api/email/send + Code.gs', async () => {
  const env = setupMockServerEnvironment();
  try {
    const adminToken = signFirebaseJwt('org.secy.cp@srmist.edu.in');
    const regInstanceId = generateRegistrationInstanceId();
    const regId = 'AICONDD101';
    env.firestore.registrations.set(regId, {
      id: regId,
      registrationId: regId,
      registrationInstanceId: regInstanceId,
      fullName: 'Dr. Kavitha Raman',
      email: 'kavitha.raman@example.edu',
      mobile: '9876543210',
      institution: 'SRMIST',
      courseOrDesignation: 'Associate Professor',
      category: 'Faculty / Academician',
      participationMode: 'Offline (On-site)',
      dietaryPreference: 'Vegetarian',
      paymentMode: 'UPI',
      transactionReference: 'UTR12345678',
      paymentAmount: 2500,
      paymentStatus: 'Pending',
      registrationStatus: 'Pending',
      createdAt: '2026-11-27T09:00:00.000Z',
    });

    const receivedEventId = buildRegistrationReceivedEventId({
      id: regId,
      registrationId: regId,
      registrationInstanceId: regInstanceId,
    });
    assert.ok(receivedEventId.endsWith(`__${regInstanceId}`));

    const recvRes = await callApiHandler(sendEmailHandler, {
      body: {
        eventId: receivedEventId,
        eventType: 'registration_received',
        registrationId: regId,
        regDocId: regId,
        sourceInstanceId: regInstanceId,
        instanceType: 'registration',
      },
    });
    assert.equal(recvRes.statusCode, 200);
    assert.equal(recvRes.body.outcome, 'SENT');
    assert.equal(recvRes.body.newlySent, true);
    assert.equal(recvRes.body.mailAppSent, true);
    assert.ok(typeof recvRes.body.sentAt === 'string' && recvRes.body.sentAt.length > 0);
    assert.equal(env.appsScriptRequests[0].eventId, receivedEventId);
    assert.equal(env.appsScriptRequests[0].sourceInstanceId, regInstanceId);
    assert.equal(env.appsScriptRequests[0].instanceType, 'registration');

    // Verify classification in client helper
    const recvClient = classifyEmailSendApiResponse({
      responseOk: true,
      httpStatus: 200,
      expectsAttachment: false,
      data: recvRes.body,
    });
    assert.equal(recvClient.outcome, 'SENT');
    assert.equal(recvClient.newlySent, true);
    assert.equal(recvClient.ok, true);

    // Step 2: Verify payment -> Confirmation (+ PDF)
    const regDoc = env.firestore.registrations.get(regId)!;
    regDoc.paymentStatus = 'Verified';
    regDoc.registrationStatus = 'Approved';
    regDoc.verifiedAt = '2026-11-27T09:10:00.000Z';

    const confEventId = buildRegistrationConfirmedEventId({
      id: regId,
      registrationId: regId,
      registrationInstanceId: regInstanceId,
    });

    const confRes = await callApiHandler(sendEmailHandler, {
      bearerToken: adminToken,
      body: {
        eventId: confEventId,
        eventType: 'registration_confirmation',
        registrationId: regId,
        regDocId: regId,
        sourceInstanceId: regInstanceId,
        instanceType: 'registration',
        attachment: {
          filename: `SRMCON2027_Receipt_${regId}.pdf`,
          mimeType: 'application/pdf',
          base64: VALID_PDF_BASE64,
        },
      },
    });
    assert.equal(confRes.statusCode, 200);
    assert.equal(confRes.body.outcome, 'SENT');
    assert.equal(confRes.body.newlySent, true);
    assert.equal(confRes.body.attachmentCount, 1);
    assert.equal(env.harness.sentMails.length, 2);
    assert.equal(
      (env.harness.sentMails[1].options.attachments as unknown[]).length,
      1
    );
  } finally {
    env.restore();
  }
});

test('Phase 3 Integration – 3, 4, 5, 6: Abstract submission & Oral/Poster/E-Poster acceptance + PDF workflows', async () => {
  const env = setupMockServerEnvironment();
  try {
    const adminToken = signFirebaseJwt('org.secy.cp@srmist.edu.in');
    const categories = [
      {
        absId: 'AICONDD-ABS-101',
        allocId: 'AICONDD-OR-2027-001',
        category: 'Oral Presentation',
      },
      {
        absId: 'AICONDD-ABS-102',
        allocId: 'AICONDD-PO-2027-001',
        category: 'Poster Presentation',
      },
      {
        absId: 'AICONDD-ABS-103',
        allocId: 'AICONDD-EP-2027-001',
        category: 'E-Poster Presentation',
      },
    ];

    for (const item of categories) {
      const absInstanceId = generateAbstractInstanceId();
      const allocInstanceId = generateAllocationInstanceId();
      env.firestore.abstractSubmissions.set(item.absId, {
        id: item.absId,
        registrationId: 'AICONDD101',
        abstractInstanceId: absInstanceId,
        title: `Novel Biomarker Study (${item.category})`,
        trackId: 'track-02',
        presentationPreference: item.category,
        officialAllocationCategory: item.category,
        presentationAllocationId: item.allocId,
        allocationInstanceId: allocInstanceId,
        allocationStatus: 'Active',
        allottedPresentationFormat: item.category,
        status: 'Accepted',
        presentingAuthor: {
          fullName: 'Dr. Arun Menon',
          email: `arun.${item.absId.toLowerCase()}@example.edu`,
          affiliation: 'SRM College of Pharmacy',
        },
        createdAt: '2026-11-27T09:15:00.000Z',
        reviewedAt: '2026-11-27T09:20:00.000Z',
      });

      // Event 3: Submission Ack
      const subEventId = buildAbstractSubmittedEventId({
        id: item.absId,
        abstractInstanceId: absInstanceId,
      });
      const subRes = await callApiHandler(sendEmailHandler, {
        body: {
          eventId: subEventId,
          eventType: 'abstract_confirmation',
          abstractId: item.absId,
          sourceInstanceId: absInstanceId,
          instanceType: 'abstract',
          attachment: {
            filename: `SRMCON2027_Submission_${item.absId}.pdf`,
            mimeType: 'application/pdf',
            base64: VALID_PDF_BASE64,
          },
        },
      });
      assert.equal(subRes.statusCode, 200);
      assert.equal(subRes.body.outcome, 'SENT');
      assert.equal(subRes.body.newlySent, true);

      // Event 4: Consolidated Acceptance & Presentation Allocation (+ PDF)
      const accEventId = buildAbstractAcceptedEventId({
        id: item.absId,
        abstractInstanceId: absInstanceId,
      });
      const accRes = await callApiHandler(sendEmailHandler, {
        bearerToken: adminToken,
        body: {
          eventId: accEventId,
          eventType: 'abstract_acceptance',
          abstractId: item.absId,
          sourceInstanceId: absInstanceId,
          instanceType: 'abstract',
          attachment: {
            filename: `SRMCON2027_Acceptance_${item.absId}.pdf`,
            mimeType: 'application/pdf',
            base64: VALID_PDF_BASE64,
          },
        },
      });
      assert.equal(accRes.statusCode, 200);
      assert.equal(accRes.body.outcome, 'SENT');
      assert.equal(accRes.body.newlySent, true);
      assert.equal(accRes.body.mailAppSent, true);
      assert.match(String(accRes.body.subject), new RegExp(item.allocId));
    }

    assert.equal(env.harness.sentMails.length, 6);
  } finally {
    env.restore();
  }
});

test('Phase 3 Integration – 7: Allocation category correction generates distinct allocationInstanceId and sends via /api/email/allocation', async () => {
  const env = setupMockServerEnvironment();
  try {
    const adminToken = signFirebaseJwt('org.secy.cp@srmist.edu.in');
    const absId = 'AICONDD-ABS-201';
    const allocId1 = 'AICONDD-PO-2027-010';
    const allocInst1 = generateAllocationInstanceId();

    env.firestore.abstractSubmissions.set(absId, {
      id: absId,
      registrationId: 'AICONDD201',
      abstractInstanceId: generateAbstractInstanceId(),
      title: 'Targeted Liposomal Delivery',
      trackId: 'track-01',
      status: 'Accepted',
      allocationStatus: 'Active',
      presentationAllocationId: allocId1,
      allocationInstanceId: allocInst1,
      officialAllocationCategory: 'Poster Presentation',
      presentingAuthor: {
        fullName: 'Ms. Divya S',
        email: 'divya.s@example.edu',
        affiliation: 'SRMIST',
      },
    });

    const eventId1 = buildAllocationEmailEventIdCanonical(allocId1, 1, allocInst1);
    assert.equal(
      buildAllocationEmailEventId({
        allocationId: allocId1,
        allocationInstanceId: allocInst1,
      }),
      eventId1
    );

    const res1 = await callApiHandler(allocationEmailHandler, {
      bearerToken: adminToken,
      body: {
        eventId: eventId1,
        abstractId: absId,
        allocationId: allocId1,
        allocationInstanceId: allocInst1,
        instanceType: 'allocation',
        attachment: {
          filename: `SRMCON2027_Allocation_${allocId1}.pdf`,
          mimeType: 'application/pdf',
          base64: VALID_PDF_BASE64,
        },
      },
    });
    assert.equal(res1.statusCode, 200);
    assert.equal(res1.body.outcome, 'SENT');
    assert.equal(res1.body.newlySent, true);
    assert.equal(res1.body.allocationInstanceId, allocInst1);

    // Category changed -> new allocationId & new allocationInstanceId
    const allocId2 = 'AICONDD-OR-2027-011';
    const allocInst2 = generateAllocationInstanceId();
    assert.notEqual(allocInst2, allocInst1);
    const absDoc = env.firestore.abstractSubmissions.get(absId)!;
    absDoc.presentationAllocationId = allocId2;
    absDoc.allocationInstanceId = allocInst2;
    absDoc.officialAllocationCategory = 'Oral Presentation';

    const eventId2 = buildAllocationEmailEventIdCanonical(allocId2, 1, allocInst2);
    const res2 = await callApiHandler(allocationEmailHandler, {
      bearerToken: adminToken,
      body: {
        eventId: eventId2,
        abstractId: absId,
        allocationId: allocId2,
        allocationInstanceId: allocInst2,
        instanceType: 'allocation',
        isResend: true,
        attachment: {
          filename: `SRMCON2027_Allocation_${allocId2}.pdf`,
          mimeType: 'application/pdf',
          base64: VALID_PDF_BASE64,
        },
      },
    });
    assert.equal(res2.statusCode, 200);
    assert.equal(res2.body.outcome, 'SENT');
    assert.equal(res2.body.newlySent, true);
    assert.equal(env.harness.sentMails.length, 2);

    // Duplicate retry of allocation eventId2 returns DUPLICATE_SUPPRESSED with sentAt: null
    const res2Dup = await callApiHandler(allocationEmailHandler, {
      bearerToken: adminToken,
      body: {
        eventId: eventId2,
        abstractId: absId,
        allocationId: allocId2,
        allocationInstanceId: allocInst2,
        instanceType: 'allocation',
        isResend: true,
        attachment: {
          filename: `SRMCON2027_Allocation_${allocId2}.pdf`,
          mimeType: 'application/pdf',
          base64: VALID_PDF_BASE64,
        },
      },
    });
    assert.equal(res2Dup.statusCode, 200);
    assert.equal(res2Dup.body.outcome, 'DUPLICATE_SUPPRESSED');
    assert.equal(res2Dup.body.newlySent, false);
    assert.equal(res2Dup.body.mailAppSent, false);
    assert.equal(res2Dup.body.sentAt, null);
    assert.ok(res2Dup.body.historicalSentAt);

    const clientDup = classifyAllocationEmailApiResponse({
      responseOk: true,
      httpStatus: 200,
      eventId: eventId2,
      data: res2Dup.body,
    });
    assert.equal(clientDup.status, 'DUPLICATE_SUPPRESSED');
    assert.equal(clientDup.outcome, 'DUPLICATE_SUPPRESSED');
    assert.equal(clientDup.newlySent, false);
    assert.equal(clientDup.sentAt, null);
    assert.equal(env.harness.sentMails.length, 2);
  } finally {
    env.restore();
  }
});

test('Phase 3 Integration – 8, 9 & 14: Sequential ID reuse & AICONDD001 recovery (23 Nov stale log NEVER suppresses or displays on 27 Nov registration)', async () => {
  const env = setupMockServerEnvironment();
  try {
    const adminToken = signFirebaseJwt('org.secy.cp@srmist.edu.in');
    // Seed 23 Nov Apps Script property AND stale 23 Nov Firestore emailLogs under legacy sequential ID
    const oldSentAt = '2026-11-23T08:46:14.000Z';
    const oldConfSentAt = '2026-11-23T08:48:53.000Z';
    env.harness.propsStore.set(
      'SENT_EVENT_EMAIL_REG_RECEIVED_AICONDD001',
      JSON.stringify({ sentAt: oldSentAt, status: 'SENT' })
    );
    env.harness.propsStore.set(
      'SENT_EVENT_EMAIL_REG_CONFIRMED_AICONDD001',
      JSON.stringify({ sentAt: oldConfSentAt, status: 'SENT' })
    );

    env.firestore.emailLogs.set('EMAIL_REG_RECEIVED_AICONDD001', {
      id: 'EMAIL_REG_RECEIVED_AICONDD001',
      eventId: 'EMAIL_REG_RECEIVED_AICONDD001',
      type: 'registration_received',
      referenceId: 'AICONDD001',
      regDocId: 'old-doc-23nov',
      status: 'Sent',
      sentAt: oldSentAt,
    });
    env.firestore.emailLogs.set('EMAIL_REG_CONFIRMED_AICONDD001', {
      id: 'EMAIL_REG_CONFIRMED_AICONDD001',
      eventId: 'EMAIL_REG_CONFIRMED_AICONDD001',
      type: 'registration_confirmation',
      referenceId: 'AICONDD001',
      regDocId: 'old-doc-23nov',
      status: 'Sent',
      sentAt: oldConfSentAt,
    });

    // 14a: Legacy-shaped 27 Nov AICONDD001 (even BEFORE instance ID assignment) MUST NOT inherit 23 Nov logs in UI
    const legacyNewReg = {
      id: 'AICONDD001',
      registrationId: 'AICONDD001',
      paymentStatus: 'Verified',
      registrationStatus: 'Approved',
      createdAt: '2026-11-27T09:00:00.000Z',
    };
    const logMap = new Map<string, Record<string, unknown>>(
      Array.from(env.firestore.emailLogs.entries())
    );
    const legacyUiView = resolveRegistrationEmailView(legacyNewReg, logMap);
    assert.equal(legacyUiView.doneStatus, 'Not Sent');
    assert.equal(legacyUiView.confStatus, 'Not Sent');
    assert.equal(legacyUiView.doneSentAt, null);
    assert.equal(legacyUiView.confSentAt, null);
    assert.equal(legacyUiView.canRetryDone, true);
    assert.equal(legacyUiView.canRetryConf, true);

    // 9 & 14b: 27 Nov AICONDD001 with new registrationInstanceId dispatches new emails without collision
    const newInstanceId = generateRegistrationInstanceId();
    const newReg27Nov = {
      id: 'AICONDD001',
      registrationId: 'AICONDD001',
      registrationInstanceId: newInstanceId,
      fullName: 'Dr. Test Participant 27Nov',
      email: 'participant27nov@example.edu',
      mobile: '9999988888',
      institution: 'SRMIST',
      courseOrDesignation: 'Research Scholar',
      category: 'PhD Scholar / Postdoc',
      participationMode: 'Offline (On-site)',
      dietaryPreference: 'Vegetarian',
      paymentMode: 'UPI',
      transactionReference: 'UTR27NOV001',
      paymentAmount: 1500,
      paymentStatus: 'Verified',
      registrationStatus: 'Approved',
      createdAt: '2026-11-27T09:00:00.000Z',
      verifiedAt: '2026-11-27T09:05:00.000Z',
    };
    env.firestore.registrations.set('AICONDD001', newReg27Nov);

    const instViewBeforeSend = resolveRegistrationEmailView(newReg27Nov, logMap);
    assert.equal(instViewBeforeSend.doneStatus, 'Not Sent');
    assert.equal(instViewBeforeSend.confStatus, 'Not Sent');
    assert.equal(instViewBeforeSend.doneSentAt, null);
    assert.equal(instViewBeforeSend.confSentAt, null);

    const newDoneEventId = buildRegistrationReceivedEventId(newReg27Nov);
    const doneRes = await callApiHandler(sendEmailHandler, {
      bearerToken: adminToken,
      body: {
        eventId: newDoneEventId,
        eventType: 'registration_received',
        registrationId: 'AICONDD001',
        regDocId: 'AICONDD001',
        sourceInstanceId: newInstanceId,
        instanceType: 'registration',
        isAdminRetry: true,
      },
    });
    assert.equal(doneRes.statusCode, 200);
    assert.equal(doneRes.body.outcome, 'SENT');
    assert.equal(doneRes.body.newlySent, true);
    assert.equal(doneRes.body.mailAppSent, true);
    assert.notEqual(doneRes.body.sentAt, oldSentAt);

    // 8: Immediate retry of the SAME newDoneEventId must return Already Sent / DUPLICATE_SUPPRESSED (never newlySent!)
    // and preserve the original cached sentAt timestamp rather than fabricating a new timestamp or returning null when known.
    const retrySameRes = await callApiHandler(sendEmailHandler, {
      bearerToken: adminToken,
      body: {
        eventId: newDoneEventId,
        eventType: 'registration_received',
        registrationId: 'AICONDD001',
        regDocId: 'AICONDD001',
        sourceInstanceId: newInstanceId,
        instanceType: 'registration',
        isAdminRetry: true,
      },
    });
    assert.equal(retrySameRes.statusCode, 200);
    assert.equal(retrySameRes.body.status, 'Already Sent');
    assert.equal(retrySameRes.body.outcome, 'DUPLICATE_SUPPRESSED');
    assert.equal(retrySameRes.body.newlySent, false);
    assert.equal(retrySameRes.body.mailAppSent, false);
    assert.equal(retrySameRes.body.sentAt, doneRes.body.sentAt);
    assert.equal(retrySameRes.body.historicalSentAt, doneRes.body.sentAt);

    const clientSuppressed = classifyEmailSendApiResponse({
      responseOk: true,
      httpStatus: 200,
      expectsAttachment: false,
      data: retrySameRes.body,
    });
    assert.equal(clientSuppressed.status, 'Already Sent');
    assert.equal(clientSuppressed.outcome, 'DUPLICATE_SUPPRESSED');
    assert.equal(clientSuppressed.newlySent, false);
    assert.equal(clientSuppressed.sentAt, doneRes.body.sentAt);

    // 8b: Also verify direct Code.gs SENT_EVENT_* suppression (serverless cold start without in-memory cache hit)
    const coldInst = generateRegistrationInstanceId();
    const coldReg = {
      id: 'AICONDD009',
      registrationId: 'AICONDD009',
      registrationInstanceId: coldInst,
      fullName: 'Cold Cache User',
      email: 'coldcache@example.edu',
      createdAt: '2026-11-27T09:30:00.000Z',
    };
    env.firestore.registrations.set('AICONDD009', coldReg);
    const coldEventId = buildRegistrationReceivedEventId(coldReg);
    env.harness.propsStore.set(
      `SENT_EVENT_${coldEventId}`,
      '2026-11-27T09:31:00.000Z'
    );
    const upstreamDupRes = await callApiHandler(sendEmailHandler, {
      bearerToken: adminToken,
      body: {
        eventId: coldEventId,
        eventType: 'registration_received',
        registrationId: 'AICONDD009',
        regDocId: 'AICONDD009',
        sourceInstanceId: coldInst,
        instanceType: 'registration',
        isAdminRetry: true,
      },
    });
    assert.equal(upstreamDupRes.statusCode, 200);
    assert.equal(upstreamDupRes.body.status, 'Already Sent');
    assert.equal(upstreamDupRes.body.outcome, 'DUPLICATE_SUPPRESSED');
    assert.equal(upstreamDupRes.body.newlySent, false);
    assert.equal(upstreamDupRes.body.mailAppSent, false);
    assert.equal(upstreamDupRes.body.sentAt, '2026-11-27T09:31:00.000Z');
    assert.equal(upstreamDupRes.body.historicalSentAt, '2026-11-27T09:31:00.000Z');

    // 8c: Duplicate response without any known original timestamp keeps sentAt === null (never fabricates now)
    const dupNoTsClient = classifyEmailSendApiResponse({
      responseOk: true,
      httpStatus: 200,
      expectsAttachment: false,
      data: {
        success: true,
        status: 'DUPLICATE_SUPPRESSED',
        duplicatePrevented: true,
        alreadySent: true,
        mailAppSent: false,
        sentAt: null,
      },
    });
    assert.equal(dupNoTsClient.status, 'Already Sent');
    assert.equal(dupNoTsClient.outcome, 'DUPLICATE_SUPPRESSED');
    assert.equal(dupNoTsClient.sentAt, null);

    // 8d: Ambiguous / mailAppSent: false without explicit duplicate flag and upstream failure must NOT map to Sent or Already Sent
    const ambiguousMailAppFalse = classifyEmailSendApiResponse({
      responseOk: true,
      httpStatus: 200,
      expectsAttachment: false,
      data: {
        success: true,
        mailAppSent: false,
      },
    });
    assert.equal(ambiguousMailAppFalse.ok, false);
    assert.equal(ambiguousMailAppFalse.status, 'Failed');
    assert.equal(ambiguousMailAppFalse.outcome, 'FAILED');
    assert.equal(ambiguousMailAppFalse.duplicatePrevented, false);

    const upstreamFailWithDupFlag = classifyEmailSendApiResponse({
      responseOk: false,
      httpStatus: 502,
      expectsAttachment: false,
      data: {
        success: false,
        status: 'FAILED',
        duplicate: true,
        mailAppSent: false,
        error: 'Upstream failure',
      },
    });
    assert.equal(upstreamFailWithDupFlag.ok, false);
    assert.equal(upstreamFailWithDupFlag.status, 'Failed');
    assert.equal(upstreamFailWithDupFlag.outcome, 'FAILED');
    assert.equal(upstreamFailWithDupFlag.duplicatePrevented, false);
  } finally {
    env.restore();
  }
});

test('Phase 3 Integration – 10: CC handling includes org.secy.cp@srmist.edu.in for external recipients and omits self-CC', async () => {
  const env = setupMockServerEnvironment();
  try {
    const extInst = generateRegistrationInstanceId();
    env.firestore.registrations.set('AICONDD301', {
      id: 'AICONDD301',
      registrationId: 'AICONDD301',
      registrationInstanceId: extInst,
      fullName: 'External Author',
      email: 'external.author@example.edu',
      createdAt: '2026-11-27T09:00:00.000Z',
    });

    await callApiHandler(sendEmailHandler, {
      body: {
        eventId: buildRegistrationReceivedEventId({
          id: 'AICONDD301',
          registrationInstanceId: extInst,
        }),
        eventType: 'registration_received',
        registrationId: 'AICONDD301',
        sourceInstanceId: extInst,
        instanceType: 'registration',
      },
    });
    assert.equal(env.harness.sentMails[0].options.cc, 'org.secy.cp@srmist.edu.in');

    const selfInst = generateRegistrationInstanceId();
    env.firestore.registrations.set('AICONDD302', {
      id: 'AICONDD302',
      registrationId: 'AICONDD302',
      registrationInstanceId: selfInst,
      fullName: 'Organising Secretary Test',
      email: 'org.secy.cp@srmist.edu.in',
      createdAt: '2026-11-27T09:00:00.000Z',
    });

    await callApiHandler(sendEmailHandler, {
      body: {
        eventId: buildRegistrationReceivedEventId({
          id: 'AICONDD302',
          registrationInstanceId: selfInst,
        }),
        eventType: 'registration_received',
        registrationId: 'AICONDD302',
        sourceInstanceId: selfInst,
        instanceType: 'registration',
      },
    });
    assert.equal(env.harness.sentMails[1].options.cc, undefined);
  } finally {
    env.restore();
  }
});

test('Phase 3 Integration – 11: Mandatory PDF attachments rejected cleanly when missing or invalid', async () => {
  const env = setupMockServerEnvironment();
  try {
    const adminToken = signFirebaseJwt('org.secy.cp@srmist.edu.in');
    const regInst = generateRegistrationInstanceId();
    env.firestore.registrations.set('AICONDD401', {
      id: 'AICONDD401',
      registrationId: 'AICONDD401',
      registrationInstanceId: regInst,
      fullName: 'Dr. NoPdf',
      email: 'nopdf@example.edu',
      paymentStatus: 'Verified',
      registrationStatus: 'Approved',
      createdAt: '2026-11-27T09:00:00.000Z',
    });

    const missingPdfRes = await callApiHandler(sendEmailHandler, {
      bearerToken: adminToken,
      body: {
        eventId: buildRegistrationConfirmedEventId({
          id: 'AICONDD401',
          registrationInstanceId: regInst,
        }),
        eventType: 'registration_confirmation',
        registrationId: 'AICONDD401',
        sourceInstanceId: regInst,
        instanceType: 'registration',
      },
    });
    assert.equal(missingPdfRes.statusCode, 400);
    assert.equal(missingPdfRes.body.success, false);
    assert.equal(env.harness.sentMails.length, 0);

    const allocInst = generateAllocationInstanceId();
    env.firestore.abstractSubmissions.set('AICONDD-ABS-401', {
      id: 'AICONDD-ABS-401',
      status: 'Accepted',
      allocationStatus: 'Active',
      presentationAllocationId: 'AICONDD-OR-2027-401',
      allocationInstanceId: allocInst,
      officialAllocationCategory: 'Oral Presentation',
      presentingAuthor: { fullName: 'Dr. BadPdf', email: 'badpdf@example.edu' },
    });

    const badPdfAllocRes = await callApiHandler(allocationEmailHandler, {
      bearerToken: adminToken,
      body: {
        eventId: buildAllocationEmailEventIdCanonical('AICONDD-OR-2027-401', 1, allocInst),
        abstractId: 'AICONDD-ABS-401',
        allocationId: 'AICONDD-OR-2027-401',
        allocationInstanceId: allocInst,
        instanceType: 'allocation',
        attachment: {
          filename: 'not-a-pdf.pdf',
          mimeType: 'application/pdf',
          base64: Buffer.from('PLAIN_TEXT_NOT_PDF', 'utf8').toString('base64'),
        },
      },
    });
    assert.equal(badPdfAllocRes.statusCode, 400);
    assert.equal(badPdfAllocRes.body.success, false);
    assert.equal(env.harness.sentMails.length, 0);
  } finally {
    env.restore();
  }
});

test('Phase 3 Integration – 12: Legacy records without instanceId remain compatible while mismatched instanceId is rejected', async () => {
  const env = setupMockServerEnvironment();
  try {
    const legacyRegId = 'AICONDD501';
    env.firestore.registrations.set(legacyRegId, {
      id: legacyRegId,
      registrationId: legacyRegId,
      fullName: 'Legacy Participant',
      email: 'legacy@example.edu',
      createdAt: '2026-11-20T10:00:00.000Z',
    });

    // Legacy eventId succeeds when record has no registrationInstanceId
    const legacyRes = await callApiHandler(sendEmailHandler, {
      body: {
        eventId: buildRegistrationReceivedEventId(legacyRegId),
        eventType: 'registration_received',
        registrationId: legacyRegId,
        instanceType: 'registration',
      },
    });
    assert.equal(legacyRes.statusCode, 200);
    assert.equal(legacyRes.body.outcome, 'SENT');

    // Supplying a foreign sourceInstanceId against a legacy record fails cleanly (400)
    const bogusInst = generateRegistrationInstanceId();
    const mismatchRes = await callApiHandler(sendEmailHandler, {
      body: {
        eventId: buildRegistrationReceivedEventId({
          id: legacyRegId,
          registrationInstanceId: bogusInst,
        }),
        eventType: 'registration_received',
        registrationId: legacyRegId,
        sourceInstanceId: bogusInst,
        instanceType: 'registration',
      },
    });
    assert.equal(mismatchRes.statusCode, 400);
    assert.equal(mismatchRes.body.outcome, 'FAILED');
  } finally {
    env.restore();
  }
});

test('Phase 3 Integration – 13: Apps Script MailApp failure maps to FAILED (never SENT, never duplicate suppressed)', async () => {
  const env = setupMockServerEnvironment();
  try {
    const regInst = generateRegistrationInstanceId();
    env.firestore.registrations.set('AICONDD601', {
      id: 'AICONDD601',
      registrationId: 'AICONDD601',
      registrationInstanceId: regInst,
      fullName: 'MailApp Fail User',
      email: 'failuser@example.edu',
      createdAt: '2026-11-27T09:00:00.000Z',
    });

    env.harness.setFailNextMailApp('Simulated Google quota/SMTP failure');

    const res = await callApiHandler(sendEmailHandler, {
      body: {
        eventId: buildRegistrationReceivedEventId({
          id: 'AICONDD601',
          registrationInstanceId: regInst,
        }),
        eventType: 'registration_received',
        registrationId: 'AICONDD601',
        sourceInstanceId: regInst,
        instanceType: 'registration',
      },
    });
    assert.equal(res.statusCode, 502);
    assert.equal(res.body.outcome, 'FAILED');
    assert.equal(res.body.newlySent, false);
    assert.equal(res.body.mailAppSent, false);
    assert.equal(res.body.sentAt, null);

    const clientFail = classifyEmailSendApiResponse({
      responseOk: false,
      httpStatus: 502,
      expectsAttachment: false,
      data: res.body,
    });
    assert.equal(clientFail.ok, false);
    assert.equal(clientFail.outcome, 'FAILED');
    assert.equal(clientFail.sentAt, null);
  } finally {
    env.restore();
  }
});

test('Phase 3 Integration – 15: AdminPortal emailStatusUi supports all 5 distinct states and never exposes Sent timestamps on Duplicate Suppressed or foreign instances', () => {
  assert.equal(normalizeAdminEmailLogStatus(undefined), 'Not Sent');
  assert.equal(normalizeAdminEmailLogStatus({ status: 'Pending' }), 'Pending');
  assert.equal(normalizeAdminEmailLogStatus({ status: 'Sent' }), 'Sent');
  assert.equal(normalizeAdminEmailLogStatus({ status: 'Delivered' }), 'Sent');
  assert.equal(
    normalizeAdminEmailLogStatus({ status: 'Already Sent' }),
    'Already Sent'
  );
  assert.equal(
    normalizeAdminEmailLogStatus({ status: 'Duplicate Suppressed' }),
    'Duplicate Suppressed'
  );
  assert.equal(
    normalizeAdminEmailLogStatus({ status: 'Failed', duplicatePrevented: true }),
    'Duplicate Suppressed'
  );
  assert.equal(normalizeAdminEmailLogStatus({ status: 'Failed' }), 'Failed');
  assert.equal(normalizeAdminEmailLogStatus({ status: 'Not Sent' }), 'Not Sent');

  // Verify resolveRegistrationEmailView preserves Sent, Already Sent (with/without sentAt), and legacy Duplicate Suppressed distinctly
  const regInstUi = generateRegistrationInstanceId();
  const regForUi = {
    id: 'AICONDD801',
    registrationId: 'AICONDD801',
    registrationInstanceId: regInstUi,
    paymentStatus: 'Verified',
    registrationStatus: 'Approved',
    createdAt: '2026-11-27T09:00:00.000Z',
  };
  const doneEvIdUi = buildRegistrationReceivedEventId(regForUi);
  const confEvIdUi = buildRegistrationConfirmedEventId(regForUi);
  const regUiMap = new Map([
    [
      doneEvIdUi,
      {
        id: doneEvIdUi,
        eventId: doneEvIdUi,
        status: 'Already Sent',
        sentAt: '2026-11-27T09:05:00.000Z',
        duplicatePrevented: true,
      },
    ],
    [
      confEvIdUi,
      {
        id: confEvIdUi,
        eventId: confEvIdUi,
        status: 'Already Sent',
        sentAt: null,
        duplicatePrevented: true,
      },
    ],
  ]);
  const regUiView = resolveRegistrationEmailView(regForUi, regUiMap);
  assert.equal(regUiView.doneStatus, 'Already Sent');
  assert.equal(regUiView.doneSentAt, '2026-11-27T09:05:00.000Z');
  assert.equal(regUiView.canRetryDone, false);
  assert.equal(regUiView.confStatus, 'Already Sent');
  assert.equal(regUiView.confSentAt, null);
  assert.equal(regUiView.canRetryConf, false);

  const absInst = generateAbstractInstanceId();
  const abs = {
    id: 'AICONDD-ABS-701',
    abstractInstanceId: absInst,
    status: 'Accepted',
    acceptancePdfStatus: 'Generated',
    acceptanceEmailStatus: 'Duplicate Suppressed',
    acceptanceEmailSentAt: '2026-11-23T08:00:00.000Z', // dirty field must never surface unless Sent
    acceptanceEmailError: 'Historical Apps Script property prevented re-send',
    allocationEmailStatus: 'Duplicate Suppressed',
    allocationEmailSentAt: '2026-11-23T08:00:00.000Z',
    allocationEmailError: 'Duplicate suppressed',
    createdAt: '2026-11-27T09:00:00.000Z',
  };

  const accEventId = buildAbstractAcceptedEventId(abs);
  const absLogMap = new Map([
    [
      accEventId,
      {
        id: accEventId,
        eventId: accEventId,
        status: 'Duplicate Suppressed',
        sentAt: null,
        error: 'Duplicate suppressed by backend email engine',
        duplicatePrevented: true,
        hasAttachment: true,
      },
    ],
  ]);

  const absView = resolveAbstractEmailView(abs, absLogMap);
  assert.equal(absView.accComm.emailStatus, 'Duplicate Suppressed');
  assert.equal(absView.accComm.sentAt, null);
  assert.equal(absView.accComm.retryAvailable, false);

  const allocModalState = resolveAllocationModalEmailState(abs);
  assert.equal(allocModalState.status, 'Duplicate Suppressed');
  assert.equal(allocModalState.sentAt, null);

  // Confirm cross-instance rejection
  const otherAbsInst = generateAbstractInstanceId();
  assert.equal(
    isEmailLogMatchingRecord(
      {
        id: buildAbstractAcceptedEventId({
          id: 'AICONDD-ABS-701',
          abstractInstanceId: otherAbsInst,
        }),
        status: 'Sent',
        sentAt: '2026-11-27T09:30:00.000Z',
      },
      abs
    ),
    false
  );

  // Also test resolveConsolidatedAcceptanceCommStatus direct
  const directComm = resolveConsolidatedAcceptanceCommStatus(abs, undefined);
  assert.equal(directComm.emailStatus, 'Duplicate Suppressed');
  assert.equal(directComm.sentAt, null);
  assert.equal(directComm.retryAvailable, false);
});

test('Phase 3 Integration – 16: Protected admin endpoints reject unauthenticated and non-admin requests', async () => {
  const env = setupMockServerEnvironment();
  try {
    const regInst = generateRegistrationInstanceId();
    const unauthConf = await callApiHandler(sendEmailHandler, {
      body: {
        eventId: buildRegistrationConfirmedEventId({
          id: 'AICONDD901',
          registrationInstanceId: regInst,
        }),
        eventType: 'registration_confirmation',
        registrationId: 'AICONDD901',
        sourceInstanceId: regInst,
        instanceType: 'registration',
        attachment: {
          filename: 'receipt.pdf',
          mimeType: 'application/pdf',
          base64: VALID_PDF_BASE64,
        },
      },
    });
    assert.equal(unauthConf.statusCode, 401);

    const nonAdminToken = signFirebaseJwt('random.user@example.com', 'non-admin-1');
    const forbiddenAlloc = await callApiHandler(allocationEmailHandler, {
      bearerToken: nonAdminToken,
      body: {
        eventId: 'EMAIL_PRES_ALLOC_AICONDD-OR-2027-001',
        abstractId: 'AICONDD-ABS-901',
        attachment: {
          filename: 'alloc.pdf',
          mimeType: 'application/pdf',
          base64: VALID_PDF_BASE64,
        },
      },
    });
    assert.equal(forbiddenAlloc.statusCode, 403);
  } finally {
    env.restore();
  }
});

test('Phase 3 Integration – 17: PDF status requires independent evidence and Already Sent / Duplicate Suppressed are never retryable', () => {
  // 1. Sent or Already Sent email with emailLogs.hasAttachment=true MUST NOT invent 'PDF Generated'
  const absInst = generateAbstractInstanceId();
  const absSentWithoutPdfProof = {
    id: 'AICONDD-ABS-851',
    abstractInstanceId: absInst,
    status: 'Accepted',
    acceptancePdfStatus: null,
    createdAt: '2026-11-27T09:00:00.000Z',
  };
  const accEventId = buildAbstractAcceptedEventId(absSentWithoutPdfProof);
  const subEventId = buildAbstractSubmittedEventId(absSentWithoutPdfProof);

  const sentWithHasAttachmentLog = {
    id: accEventId,
    eventId: accEventId,
    status: 'Sent',
    sentAt: '2026-11-27T09:10:00.000Z',
    hasAttachment: true,
  };
  const commSentNoProof = resolveConsolidatedAcceptanceCommStatus(
    absSentWithoutPdfProof,
    sentWithHasAttachmentLog
  );
  assert.equal(commSentNoProof.emailStatus, 'Email Sent');
  assert.equal(commSentNoProof.pdfStatus, 'Pending');
  assert.equal(commSentNoProof.retryAvailable, false);

  const alreadySentWithHasAttachmentLog = {
    id: accEventId,
    eventId: accEventId,
    status: 'Already Sent',
    sentAt: '2026-11-27T09:10:00.000Z',
    hasAttachment: true,
    duplicatePrevented: true,
  };
  const commAlreadyNoProof = resolveConsolidatedAcceptanceCommStatus(
    absSentWithoutPdfProof,
    alreadySentWithHasAttachmentLog
  );
  assert.equal(commAlreadyNoProof.emailStatus, 'Already Sent');
  assert.equal(commAlreadyNoProof.pdfStatus, 'Pending');
  assert.equal(commAlreadyNoProof.retryAvailable, false);

  // 2. Explicit acceptancePdfStatus === 'Generated' displays 'PDF Generated'
  const commPdfGenerated = resolveConsolidatedAcceptanceCommStatus(
    { ...absSentWithoutPdfProof, acceptancePdfStatus: 'Generated' },
    sentWithHasAttachmentLog
  );
  assert.equal(commPdfGenerated.pdfStatus, 'PDF Generated');
  assert.equal(commPdfGenerated.emailStatus, 'Email Sent');
  assert.equal(commPdfGenerated.retryAvailable, false);

  // 3. Explicit acceptancePdfStatus === 'Failed' displays 'PDF Failed'
  const commPdfFailedWithPendingEmail = resolveConsolidatedAcceptanceCommStatus(
    { ...absSentWithoutPdfProof, acceptancePdfStatus: 'Failed' },
    undefined
  );
  assert.equal(commPdfFailedWithPendingEmail.pdfStatus, 'PDF Failed');
  assert.equal(commPdfFailedWithPendingEmail.retryAvailable, true);

  // Even if acceptancePdfStatus === 'Failed', Already Sent or Duplicate Suppressed MUST NEVER be retryable
  assert.equal(
    resolveConsolidatedAcceptanceCommStatus(
      { ...absSentWithoutPdfProof, acceptancePdfStatus: 'Failed' },
      alreadySentWithHasAttachmentLog
    ).retryAvailable,
    false
  );
  assert.equal(
    resolveConsolidatedAcceptanceCommStatus(
      { ...absSentWithoutPdfProof, acceptancePdfStatus: 'Failed' },
      {
        id: accEventId,
        eventId: accEventId,
        status: 'Duplicate Suppressed',
        sentAt: null,
        hasAttachment: true,
        duplicatePrevented: true,
      }
    ).retryAvailable,
    false
  );

  // 4. Already Sent & Duplicate Suppressed are NOT retryable for Registration Done/Conf or Abstract Submission
  const regInst = generateRegistrationInstanceId();
  const verifiedReg = {
    id: 'AICONDD851',
    registrationId: 'AICONDD851',
    registrationInstanceId: regInst,
    paymentStatus: 'Verified',
    registrationStatus: 'Approved',
    createdAt: '2026-11-27T09:00:00.000Z',
  };
  const doneEv = buildRegistrationReceivedEventId(verifiedReg);
  const confEv = buildRegistrationConfirmedEventId(verifiedReg);

  const dupRegView = resolveRegistrationEmailView(
    verifiedReg,
    new Map([
      [doneEv, { id: doneEv, eventId: doneEv, status: 'Duplicate Suppressed', duplicatePrevented: true }],
      [confEv, { id: confEv, eventId: confEv, status: 'Duplicate Suppressed', duplicatePrevented: true }],
    ])
  );
  assert.equal(dupRegView.doneStatus, 'Duplicate Suppressed');
  assert.equal(dupRegView.confStatus, 'Duplicate Suppressed');
  assert.equal(dupRegView.canRetryDone, false);
  assert.equal(dupRegView.canRetryConf, false);

  const alreadyRegView = resolveRegistrationEmailView(
    verifiedReg,
    new Map([
      [doneEv, { id: doneEv, eventId: doneEv, status: 'Already Sent', sentAt: '2026-11-27T09:05:00.000Z' }],
      [confEv, { id: confEv, eventId: confEv, status: 'Already Sent', sentAt: '2026-11-27T09:06:00.000Z' }],
    ])
  );
  assert.equal(alreadyRegView.doneStatus, 'Already Sent');
  assert.equal(alreadyRegView.confStatus, 'Already Sent');
  assert.equal(alreadyRegView.canRetryDone, false);
  assert.equal(alreadyRegView.canRetryConf, false);

  const absDupOrAlreadyView = resolveAbstractEmailView(
    absSentWithoutPdfProof,
    new Map([
      [subEventId, { id: subEventId, eventId: subEventId, status: 'Duplicate Suppressed', duplicatePrevented: true }],
      [accEventId, { id: accEventId, eventId: accEventId, status: 'Already Sent', sentAt: '2026-11-27T09:10:00.000Z' }],
    ])
  );
  assert.equal(absDupOrAlreadyView.subStatus, 'Duplicate Suppressed');
  assert.equal(absDupOrAlreadyView.canRetrySub, false);
  assert.equal(absDupOrAlreadyView.accComm.emailStatus, 'Already Sent');
  assert.equal(absDupOrAlreadyView.accComm.retryAvailable, false);

  // 5. Genuine Failed and Not Sent retain appropriate retry eligibility
  const failedAndNotSentRegView = resolveRegistrationEmailView(
    verifiedReg,
    new Map([
      [doneEv, { id: doneEv, eventId: doneEv, status: 'Failed', error: 'SMTP timeout' }],
    ])
  );
  assert.equal(failedAndNotSentRegView.doneStatus, 'Failed');
  assert.equal(failedAndNotSentRegView.canRetryDone, true);
  assert.equal(failedAndNotSentRegView.confStatus, 'Not Sent');
  assert.equal(failedAndNotSentRegView.canRetryConf, true);

  const failedAndNotSentAbsView = resolveAbstractEmailView(
    absSentWithoutPdfProof,
    new Map([
      [subEventId, { id: subEventId, eventId: subEventId, status: 'Failed', error: 'Quota exceeded' }],
      [accEventId, { id: accEventId, eventId: accEventId, status: 'Failed', error: 'Upstream 502' }],
    ])
  );
  assert.equal(failedAndNotSentAbsView.subStatus, 'Failed');
  assert.equal(failedAndNotSentAbsView.canRetrySub, true);
  assert.equal(failedAndNotSentAbsView.accComm.emailStatus, 'Email Failed');
  assert.equal(failedAndNotSentAbsView.accComm.retryAvailable, true);

  const notSentAccComm = resolveConsolidatedAcceptanceCommStatus(
    { ...absSentWithoutPdfProof, acceptanceEmailStatus: 'Not Sent' },
    undefined
  );
  assert.equal(notSentAccComm.emailStatus, 'Pending');
  assert.equal(notSentAccComm.pdfStatus, 'Pending');

  const explicitFailedFieldComm = resolveConsolidatedAcceptanceCommStatus(
    { ...absSentWithoutPdfProof, acceptanceEmailStatus: 'Failed' },
    undefined
  );
  assert.equal(explicitFailedFieldComm.emailStatus, 'Email Failed');
  assert.equal(explicitFailedFieldComm.retryAvailable, true);
});

test('Phase 3 Integration – 18: Successful email dispatch with missing acceptancePdfStatus renders Sent + Pending (never PDF Generated)', () => {
  // Exact scenario: email dispatch returns success: true, status: 'Sent', acceptancePdfStatus missing/undefined
  const missingPdfFeedback = resolveAcceptanceDispatchFeedback({
    allocationId: 'AICONDD-OR-2027-088',
    category: 'Oral Presentation',
    emailResult: {
      success: true,
      status: 'Sent',
      acceptancePdfStatus: undefined,
    },
  });
  assert.equal(missingPdfFeedback.emailStatus, 'Sent');
  assert.equal(missingPdfFeedback.pdfStatus, 'Pending');
  assert.equal(missingPdfFeedback.emailError, null);

  // Explicit 'Generated' and 'Failed' must still pass through cleanly
  const generatedPdfFeedback = resolveAcceptanceDispatchFeedback({
    allocationId: 'AICONDD-OR-2027-088',
    category: 'Oral Presentation',
    emailResult: {
      success: true,
      status: 'Sent',
      acceptancePdfStatus: 'Generated',
    },
  });
  assert.equal(generatedPdfFeedback.emailStatus, 'Sent');
  assert.equal(generatedPdfFeedback.pdfStatus, 'Generated');

  const failedPdfFeedback = resolveAcceptanceDispatchFeedback({
    allocationId: 'AICONDD-OR-2027-088',
    category: 'Oral Presentation',
    emailResult: {
      success: true,
      status: 'Sent',
      acceptancePdfStatus: 'Failed',
    },
  });
  assert.equal(failedPdfFeedback.emailStatus, 'Sent');
  assert.equal(failedPdfFeedback.pdfStatus, 'Failed');

  // Consolidated UI view also keeps email Sent and PDF Pending when acceptancePdfStatus is missing
  const absInst = generateAbstractInstanceId();
  const absMissingPdf = {
    id: 'AICONDD-ABS-888',
    abstractInstanceId: absInst,
    status: 'Accepted',
    createdAt: '2026-11-27T10:00:00.000Z',
  };
  const accEvId = buildAbstractAcceptedEventId(absMissingPdf);
  const consolidatedView = resolveConsolidatedAcceptanceCommStatus(absMissingPdf, {
    id: accEvId,
    eventId: accEvId,
    status: 'Sent',
    sentAt: '2026-11-27T10:01:00.000Z',
    hasAttachment: true,
  });
  assert.equal(consolidatedView.emailStatus, 'Email Sent');
  assert.equal(consolidatedView.pdfStatus, 'Pending');
  assert.equal(consolidatedView.retryAvailable, false);

  // Ensure AdminPortal.tsx no longer contains the unsafe `acceptancePdfStatus || 'Generated'` fallback
  assert.equal(
    ADMIN_PORTAL_SOURCE.includes("emailResult.acceptancePdfStatus || 'Generated'"),
    false
  );
});

test('Phase 3 Integration – 19: Apps Script version diagnostic, fixture mismatch detection, and safe health telemetry', async (t) => {
  const initialDiag = diagnoseAppsScriptVersion({
    configuredUrl: INITIAL_ENV_APPS_SCRIPT_URL,
    liveVersion: null,
    fixtureVersion: FIXTURE_CODE_GS_VERSION,
    expectedVersion: EXPECTED_APPS_SCRIPT_VERSION,
  });

  t.diagnostic(
    `[Version Diagnostic] Suite Scope: Repository VM Fixture (docs/google-apps-script/Code.gs) — does NOT test live Apps Script deployment or send live emails.`
  );
  t.diagnostic(`[Version Diagnostic] Configured Live Endpoint: ${initialDiag.configuredEndpoint}`);
  t.diagnostic(`[Version Diagnostic] Expected Apps Script Version: ${initialDiag.expectedVersion}`);
  t.diagnostic(
    `[Version Diagnostic] Repository Fixture Version (Code.gs): ${initialDiag.fixtureVersion || 'UNKNOWN'} (fixtureStatus=${initialDiag.fixtureStatus})`
  );
  t.diagnostic(
    `[Version Diagnostic] Live Apps Script Version: ${initialDiag.liveVersion || 'NOT_QUERIED'} (liveStatus=${initialDiag.liveStatus}, overall=${initialDiag.status})`
  );

  // 1. Fixture version must be reliably identifiable and match expected version (fails loudly if older fixture like 2027.5 is present)
  assert.ok(
    FIXTURE_CODE_GS_VERSION,
    'Could not identify SCRIPT_VERSION in docs/google-apps-script/Code.gs'
  );
  assert.equal(
    FIXTURE_CODE_GS_VERSION,
    EXPECTED_APPS_SCRIPT_VERSION,
    `FIXTURE MISMATCH: docs/google-apps-script/Code.gs is "${FIXTURE_CODE_GS_VERSION}" while expected version is "${EXPECTED_APPS_SCRIPT_VERSION}". Tests run against the repository fixture only and do not validate a different live deployment.`
  );

  // 2. Explicit unit checks for all four diagnostic statuses (MATCH, FIXTURE MISMATCH, LIVE VERSION MISMATCH, UNKNOWN)
  const olderFixtureDiag = diagnoseAppsScriptVersion({
    configuredUrl: 'https://script.google.com/macros/s/SECRET_DEPLOYMENT_ID/exec',
    liveVersion: '2027.6-instance-idempotency',
    fixtureVersion: '2027.5',
    expectedVersion: '2027.6-instance-idempotency',
  });
  assert.equal(olderFixtureDiag.status, 'FIXTURE MISMATCH');
  assert.equal(olderFixtureDiag.fixtureStatus, 'FIXTURE MISMATCH');
  assert.equal(olderFixtureDiag.liveStatus, 'MATCH');
  assert.equal(
    olderFixtureDiag.configuredEndpoint,
    'https://script.google.com/macros/s/[REDACTED]/exec'
  );
  assert.equal(olderFixtureDiag.configuredEndpoint.includes('SECRET_DEPLOYMENT_ID'), false);

  const liveMismatchDiag = diagnoseAppsScriptVersion({
    configuredUrl: 'https://script.google.com/macros/s/SECRET_DEPLOYMENT_ID/exec',
    liveVersion: '2027.5',
    fixtureVersion: '2027.6-instance-idempotency',
    expectedVersion: '2027.6-instance-idempotency',
  });
  assert.equal(liveMismatchDiag.status, 'LIVE VERSION MISMATCH');
  assert.equal(liveMismatchDiag.liveStatus, 'LIVE VERSION MISMATCH');

  const reachableButMissingVersionDiag = diagnoseAppsScriptVersion({
    configuredUrl: 'https://script.google.com/macros/s/SECRET_DEPLOYMENT_ID/exec',
    liveVersion: null,
    fixtureVersion: '2027.6-instance-idempotency',
    expectedVersion: '2027.6-instance-idempotency',
  });
  assert.equal(reachableButMissingVersionDiag.status, 'UNKNOWN');
  assert.equal(reachableButMissingVersionDiag.liveStatus, 'UNKNOWN');

  const matchedDiag = diagnoseAppsScriptVersion({
    configuredUrl: 'https://script.google.com/macros/s/SECRET_DEPLOYMENT_ID/exec',
    liveVersion: '2027.6-instance-idempotency',
    fixtureVersion: '2027.6-instance-idempotency',
    expectedVersion: '2027.6-instance-idempotency',
  });
  assert.equal(matchedDiag.status, 'MATCH');

  // 3. Safe /api/email/health verification in mock environment (zero emails sent, zero props/DB modified)
  const env = setupMockServerEnvironment();
  try {
    const propsCountBefore = env.harness.propsStore.size;

    // 3a: Reachable endpoint omitting `version` MUST report versionStatus === 'UNKNOWN' (never 'MATCH')
    env.overrideAppsScriptResponse(() => ({
      success: true,
      service: 'SRMCOP Conference Email Service',
      remainingQuota: 1400,
    }));
    const missingVerRes = await callApiHandler(healthEmailHandler, {});
    assert.equal(missingVerRes.statusCode, 200);
    assert.equal(missingVerRes.body.version, undefined);
    assert.equal(missingVerRes.body.versionStatus, 'UNKNOWN');
    assert.equal(
      missingVerRes.body.configuredEndpoint,
      'https://script.google.com/macros/s/[REDACTED]/exec'
    );
    assert.equal(JSON.stringify(missingVerRes.body).includes('test-phase3-exec'), false);
    assert.equal(JSON.stringify(missingVerRes.body).includes('phase3-test-secret'), false);

    // 3b: Older upstream version reports LIVE VERSION MISMATCH
    env.overrideAppsScriptResponse(() => ({
      success: true,
      service: 'SRMCOP Conference Email Service',
      version: '2027.5',
      remainingQuota: 1400,
    }));
    const oldVerRes = await callApiHandler(healthEmailHandler, {});
    assert.equal(oldVerRes.statusCode, 200);
    assert.equal(oldVerRes.body.version, '2027.5');
    assert.equal(oldVerRes.body.versionStatus, 'LIVE VERSION MISMATCH');

    // 3c: Repository VM fixture Code.gs health response agrees with FIXTURE_CODE_GS_VERSION
    env.overrideAppsScriptResponse(null);
    const fixtureHealthRes = await callApiHandler(healthEmailHandler, {});
    assert.equal(fixtureHealthRes.statusCode, 200);
    assert.equal(fixtureHealthRes.body.version, FIXTURE_CODE_GS_VERSION);
    assert.equal(fixtureHealthRes.body.expectedVersion, EXPECTED_APPS_SCRIPT_VERSION);
    assert.equal(fixtureHealthRes.body.versionStatus, 'MATCH');
    assert.equal(env.harness.sentMails.length, 0);
    assert.equal(env.harness.propsStore.size, propsCountBefore);
  } finally {
    env.restore();
  }
});

test('Phase 3 Integration – 20: Strict fresh-send confirmation & zero synthetic sentAt in Official Presentation Allocation Email Workflow', async () => {
  const eventId = 'EMAIL_ALLOCATION_AICONDD-OR-2027-099__ALLOCI_TEST01';

  // 1. Explicit fresh dispatch confirmation with a valid sentAt -> SENT
  const validSentAt = '2026-11-28T06:15:30.000Z';
  const freshWithSentAt = classifyAllocationEmailApiResponse({
    responseOk: true,
    httpStatus: 200,
    eventId,
    data: {
      success: true,
      status: 'SENT',
      outcome: 'SENT',
      newlySent: true,
      mailAppSent: true,
      duplicatePrevented: false,
      alreadySent: false,
      sentAt: validSentAt,
    },
  });
  assert.equal(freshWithSentAt.success, true);
  assert.equal(freshWithSentAt.status, 'SENT');
  assert.equal(freshWithSentAt.outcome, 'SENT');
  assert.equal(freshWithSentAt.newlySent, true);
  assert.equal(freshWithSentAt.duplicatePrevented, false);
  assert.equal(freshWithSentAt.sentAt, validSentAt);
  assert.equal(freshWithSentAt.historicalSentAt, validSentAt);
  assert.equal(freshWithSentAt.error, null);

  // 2. Explicit fresh dispatch confirmation without sentAt -> SENT with sentAt: null (never manufactured)
  const freshWithoutSentAt = classifyAllocationEmailApiResponse({
    responseOk: true,
    httpStatus: 200,
    eventId,
    data: {
      success: true,
      status: 'SENT',
      outcome: 'SENT',
      newlySent: true,
      mailAppSent: true,
      duplicatePrevented: false,
      alreadySent: false,
    },
  });
  assert.equal(freshWithoutSentAt.success, true);
  assert.equal(freshWithoutSentAt.status, 'SENT');
  assert.equal(freshWithoutSentAt.outcome, 'SENT');
  assert.equal(freshWithoutSentAt.newlySent, true);
  assert.equal(freshWithoutSentAt.sentAt, null);
  assert.equal(freshWithoutSentAt.historicalSentAt, null);

  // 3. success: true without explicit fresh-dispatch confirmation -> NOT SENT (FAILED)
  const bareSuccess = classifyAllocationEmailApiResponse({
    responseOk: true,
    httpStatus: 200,
    eventId,
    data: { success: true },
  });
  assert.equal(bareSuccess.success, false);
  assert.equal(bareSuccess.status, 'FAILED');
  assert.equal(bareSuccess.outcome, 'FAILED');
  assert.equal(bareSuccess.newlySent, false);
  assert.equal(bareSuccess.sentAt, null);
  assert.ok(bareSuccess.error);

  const sentStatusOnlyNoFlags = classifyAllocationEmailApiResponse({
    responseOk: true,
    httpStatus: 200,
    eventId,
    data: { success: true, status: 'SENT' },
  });
  assert.equal(sentStatusOnlyNoFlags.success, false);
  assert.equal(sentStatusOnlyNoFlags.status, 'FAILED');
  assert.equal(sentStatusOnlyNoFlags.newlySent, false);
  assert.equal(sentStatusOnlyNoFlags.sentAt, null);

  const missingMailAppSent = classifyAllocationEmailApiResponse({
    responseOk: true,
    httpStatus: 200,
    eventId,
    data: { success: true, status: 'SENT', outcome: 'SENT', newlySent: true },
  });
  assert.equal(missingMailAppSent.success, false);
  assert.equal(missingMailAppSent.status, 'FAILED');
  assert.equal(missingMailAppSent.newlySent, false);

  const missingNewlySent = classifyAllocationEmailApiResponse({
    responseOk: true,
    httpStatus: 200,
    eventId,
    data: { success: true, status: 'SENT', outcome: 'SENT', mailAppSent: true },
  });
  assert.equal(missingNewlySent.success, false);
  assert.equal(missingNewlySent.status, 'FAILED');
  assert.equal(missingNewlySent.newlySent, false);

  const conflictingOutcome = classifyAllocationEmailApiResponse({
    responseOk: true,
    httpStatus: 200,
    eventId,
    data: {
      success: true,
      status: 'SENT',
      outcome: 'QUEUED',
      newlySent: true,
      mailAppSent: true,
    },
  });
  assert.equal(conflictingOutcome.success, false);
  assert.equal(conflictingOutcome.status, 'FAILED');
  assert.equal(conflictingOutcome.newlySent, false);

  // 4. success: true with alreadySent: true -> DUPLICATE_SUPPRESSED
  const prevTimestamp = '2026-11-26T09:30:00.000Z';
  const dupAlreadySent = classifyAllocationEmailApiResponse({
    responseOk: true,
    httpStatus: 200,
    eventId,
    data: { success: true, alreadySent: true, historicalSentAt: prevTimestamp },
  });
  assert.equal(dupAlreadySent.success, true);
  assert.equal(dupAlreadySent.status, 'DUPLICATE_SUPPRESSED');
  assert.equal(dupAlreadySent.outcome, 'DUPLICATE_SUPPRESSED');
  assert.equal(dupAlreadySent.newlySent, false);
  assert.equal(dupAlreadySent.sentAt, null);
  assert.equal(dupAlreadySent.historicalSentAt, prevTimestamp);
  assert.equal(dupAlreadySent.duplicatePrevented, true);

  // 5. success: true with duplicatePrevented: true -> DUPLICATE_SUPPRESSED
  const dupPrevented = classifyAllocationEmailApiResponse({
    responseOk: true,
    httpStatus: 200,
    eventId,
    data: { success: true, duplicatePrevented: true, sentAt: prevTimestamp },
  });
  assert.equal(dupPrevented.success, true);
  assert.equal(dupPrevented.status, 'DUPLICATE_SUPPRESSED');
  assert.equal(dupPrevented.outcome, 'DUPLICATE_SUPPRESSED');
  assert.equal(dupPrevented.newlySent, false);
  assert.equal(dupPrevented.sentAt, null);
  assert.equal(dupPrevented.historicalSentAt, prevTimestamp);
  assert.equal(dupPrevented.duplicatePrevented, true);

  // 6. newlySent: false (even if status says SENT) -> DUPLICATE_SUPPRESSED
  const dupNewlySentFalse = classifyAllocationEmailApiResponse({
    responseOk: true,
    httpStatus: 200,
    eventId,
    data: { success: true, status: 'SENT', newlySent: false },
  });
  assert.equal(dupNewlySentFalse.success, true);
  assert.equal(dupNewlySentFalse.status, 'DUPLICATE_SUPPRESSED');
  assert.equal(dupNewlySentFalse.outcome, 'DUPLICATE_SUPPRESSED');
  assert.equal(dupNewlySentFalse.newlySent, false);
  assert.equal(dupNewlySentFalse.sentAt, null);
  assert.equal(dupNewlySentFalse.duplicatePrevented, true);

  // 7. mailAppSent: false -> DUPLICATE_SUPPRESSED
  const dupMailAppFalse = classifyAllocationEmailApiResponse({
    responseOk: true,
    httpStatus: 200,
    eventId,
    data: { success: true, status: 'SENT', newlySent: true, mailAppSent: false },
  });
  assert.equal(dupMailAppFalse.success, true);
  assert.equal(dupMailAppFalse.status, 'DUPLICATE_SUPPRESSED');
  assert.equal(dupMailAppFalse.outcome, 'DUPLICATE_SUPPRESSED');
  assert.equal(dupMailAppFalse.newlySent, false);
  assert.equal(dupMailAppFalse.sentAt, null);
  assert.equal(dupMailAppFalse.duplicatePrevented, true);

  // 8. Explicit DUPLICATE_SUPPRESSED status -> DUPLICATE_SUPPRESSED
  const explicitDup = classifyAllocationEmailApiResponse({
    responseOk: true,
    httpStatus: 200,
    eventId,
    data: {
      success: true,
      status: 'DUPLICATE_SUPPRESSED',
      outcome: 'DUPLICATE_SUPPRESSED',
      historicalSentAt: prevTimestamp,
    },
  });
  assert.equal(explicitDup.success, true);
  assert.equal(explicitDup.status, 'DUPLICATE_SUPPRESSED');
  assert.equal(explicitDup.outcome, 'DUPLICATE_SUPPRESSED');
  assert.equal(explicitDup.newlySent, false);
  assert.equal(explicitDup.sentAt, null);
  assert.equal(explicitDup.historicalSentAt, prevTimestamp);
  assert.equal(explicitDup.duplicatePrevented, true);

  // 9. Explicit FAILED response -> FAILED
  const explicitFailed = classifyAllocationEmailApiResponse({
    responseOk: true,
    httpStatus: 200,
    eventId,
    data: {
      success: false,
      status: 'FAILED',
      outcome: 'FAILED',
      error: 'MailApp daily quota exceeded.',
    },
  });
  assert.equal(explicitFailed.success, false);
  assert.equal(explicitFailed.status, 'FAILED');
  assert.equal(explicitFailed.outcome, 'FAILED');
  assert.equal(explicitFailed.newlySent, false);
  assert.equal(explicitFailed.sentAt, null);
  assert.equal(explicitFailed.error, 'MailApp daily quota exceeded.');

  // 10. HTTP failure -> FAILED
  const httpFailure = classifyAllocationEmailApiResponse({
    responseOk: false,
    httpStatus: 502,
    eventId,
    data: {
      success: true,
      status: 'SENT',
      outcome: 'SENT',
      newlySent: true,
      mailAppSent: true,
      sentAt: validSentAt,
    },
  });
  assert.equal(httpFailure.success, false);
  assert.equal(httpFailure.status, 'FAILED');
  assert.equal(httpFailure.outcome, 'FAILED');
  assert.equal(httpFailure.newlySent, false);
  assert.equal(httpFailure.sentAt, null);

  // 11a. Verify backend handler + client classifier contain zero fake sentAt generation
  assert.equal(ALLOCATION_EMAIL_SERVICE_SOURCE.includes('new Date().toISOString()'), false);
  assert.equal(
    ALLOCATION_API_SOURCE.includes('rawUpstreamSentAt || new Date().toISOString()'),
    false
  );

  // 11b. Backend handler preserves sentAt: null when upstream Apps Script omits sentAt
  const env = setupMockServerEnvironment();
  try {
    const adminToken = signFirebaseJwt('org.secy.cp@srmist.edu.in');
    const absId = 'AICONDD-ABS-911';
    const allocId = 'AICONDD-OR-2027-911';
    const allocInst = generateAllocationInstanceId();
    env.firestore.abstractSubmissions.set(absId, {
      id: absId,
      abstractInstanceId: generateAbstractInstanceId(),
      title: 'Allocation Missing SentAt Check',
      trackId: 'track-01',
      status: 'Accepted',
      allocationStatus: 'Active',
      presentationAllocationId: allocId,
      allocationInstanceId: allocInst,
      officialAllocationCategory: 'Oral Presentation',
      presentingAuthor: {
        fullName: 'Dr. Kavitha R',
        email: 'kavitha.r@example.edu',
      },
    });
    env.overrideAppsScriptResponse(() => ({
      success: true,
      status: 'SENT',
      outcome: 'SENT',
      newlySent: true,
      mailAppSent: true,
      attachmentReceived: true,
      blobCreated: true,
      attachmentCount: 1,
      // Intentionally omit `sentAt`
    }));
    const evId = buildAllocationEmailEventIdCanonical(allocId, 1, allocInst);
    const apiRes = await callApiHandler(allocationEmailHandler, {
      bearerToken: adminToken,
      body: {
        eventId: evId,
        abstractId: absId,
        allocationId: allocId,
        allocationInstanceId: allocInst,
        instanceType: 'allocation',
        attachment: {
          filename: `SRMCON2027_Allocation_${allocId}.pdf`,
          mimeType: 'application/pdf',
          base64: VALID_PDF_BASE64,
        },
      },
    });
    assert.equal(apiRes.statusCode, 200);
    assert.equal(apiRes.body.status, 'SENT');
    assert.equal(apiRes.body.newlySent, true);
    assert.equal(apiRes.body.mailAppSent, true);
    assert.equal(apiRes.body.sentAt, null);
    assert.equal(apiRes.body.historicalSentAt, null);

    const classifiedFromApi = classifyAllocationEmailApiResponse({
      responseOk: true,
      httpStatus: 200,
      eventId: evId,
      data: apiRes.body,
    });
    assert.equal(classifiedFromApi.status, 'SENT');
    assert.equal(classifiedFromApi.newlySent, true);
    assert.equal(classifiedFromApi.sentAt, null);
  } finally {
    env.restore();
  }

  // 11c. Tracking patch & UI state keep sentAt: null cleanly and block resend of Sent record
  const trackingPatchMissingTs = buildAllocationEmailTrackingPatch({
    allocationId: 'AICONDD-OR-2027-099',
    status: 'Sent',
    sentAt: null,
    error: null,
    existingHistory: [
      {
        allocationId: 'AICONDD-OR-2027-099',
        category: 'Oral Presentation',
        allocatedAt: '2026-11-28T06:00:00.000Z',
        allocatedBy: 'org.secy.cp@srmist.edu.in',
        status: 'Active',
        emailStatus: 'Pending',
        emailSentAt: null,
      },
    ],
  });
  assert.equal(trackingPatchMissingTs.allocationEmailStatus, 'Sent');
  assert.equal(trackingPatchMissingTs.allocationEmailSentAt, null);
  const patchedHistory = trackingPatchMissingTs.allocationHistory as Array<Record<string, unknown>>;
  assert.equal(patchedHistory[0].emailStatus, 'Sent');
  assert.equal(patchedHistory[0].emailSentAt, null);

  const modalStateMissingTs = resolveAllocationModalEmailState({
    id: 'AICONDD-ABS-099',
    allocationEmailStatus: 'Sent',
    allocationEmailSentAt: null,
    allocationEmailError: null,
  });
  assert.equal(modalStateMissingTs.status, 'Sent');
  assert.equal(modalStateMissingTs.sentAt, null);
  assert.equal(
    formatAllocationModalEmailDescription(modalStateMissingTs),
    'Sent (dispatch timestamp unavailable)'
  );

  // Missing timestamp MUST NOT enable initial resend for an already-confirmed Sent allocation
  const initialGuardRes = await sendOfficialPresentationAllocationEmail({
    abstract: {
      id: 'AICONDD-ABS-099',
      abstractId: 'AICONDD-ABS-099',
      title: 'Guard Check',
      trackId: 'track-01',
      status: 'Accepted',
      allocationStatus: 'Active',
      presentationAllocationId: 'AICONDD-OR-2027-099',
      allocationInstanceId: generateAllocationInstanceId(),
      officialAllocationCategory: 'Oral Presentation',
      allocationEmailStatus: 'Sent',
      allocationEmailSentAt: null,
      presentingAuthor: {
        fullName: 'Dr. Test',
        email: 'test@example.edu',
        affiliation: 'SRMIST',
      },
      createdAt: '2026-11-28T06:00:00.000Z',
    } as never,
    isResend: false,
  });
  assert.equal(initialGuardRes.outcome, 'DUPLICATE_SUPPRESSED');
  assert.equal(initialGuardRes.newlySent, false);
  assert.equal(initialGuardRes.duplicatePrevented, true);
  assert.equal(initialGuardRes.sentAt, null);
});



