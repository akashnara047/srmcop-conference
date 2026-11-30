import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import {
  buildAbstractAcceptedEventId,
  buildAbstractSubmittedEventId,
  buildAllocationEmailEventIdCanonical,
  buildRegistrationConfirmedEventId,
  buildRegistrationReceivedEventId,
} from '../src/lib/eventIdentity.ts';

const CODE_GS_PATH = path.resolve(process.cwd(), 'docs/google-apps-script/Code.gs');
const CODE_GS_SOURCE = fs.readFileSync(CODE_GS_PATH, 'utf8');

const VALID_PDF_BASE64 = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF', 'utf8').toString('base64');
const INVALID_NON_PDF_BASE64 = Buffer.from('NOT_A_PDF_HEADER_CONTENT', 'utf8').toString('base64');

interface SentMailRecord {
  recipient: string;
  subject: string;
  body: string;
  options: Record<string, unknown>;
}

interface AppsScriptHarness {
  invoke: (body: unknown) => Record<string, unknown>;
  invokeRaw: (rawContents: string | null) => Record<string, unknown>;
  propsStore: Map<string, string>;
  cacheStore: Map<string, string>;
  sentMails: SentMailRecord[];
  logs: string[];
  setMailAppFailure: (fn: (() => void) | null) => void;
  setLockFailure: (shouldThrow: boolean) => void;
}

function createAppsScriptHarness(initialProps?: Record<string, string>): AppsScriptHarness {
  const propsStore = new Map<string, string>(
    Object.entries(
      initialProps ?? {
        VERCEL_EMAIL_SECRET: 'test-secret-phase2-token',
        EMAIL_CC_ADDRESS: 'org.secy.cp@srmist.edu.in',
      }
    )
  );
  const cacheStore = new Map<string, string>();
  const sentMails: SentMailRecord[] = [];
  const logs: string[] = [];

  let mailAppFailure: (() => void) | null = null;
  let lockShouldFail = false;
  let remainingQuota = 1500;

  const sandbox: Record<string, unknown> = {
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key: string) => (propsStore.has(key) ? propsStore.get(key)! : null),
        setProperty: (key: string, val: string) => {
          propsStore.set(key, String(val));
        },
        deleteProperty: (key: string) => {
          propsStore.delete(key);
        },
        getProperties: () => Object.fromEntries(propsStore.entries()),
      }),
    },
    CacheService: {
      getScriptCache: () => ({
        get: (key: string) => (cacheStore.has(key) ? cacheStore.get(key)! : null),
        put: (key: string, val: string, _ttlSeconds?: number) => {
          cacheStore.set(key, String(val));
        },
        remove: (key: string) => {
          cacheStore.delete(key);
        },
      }),
    },
    LockService: {
      getScriptLock: () => ({
        waitLock: (_ms: number) => {
          if (lockShouldFail) {
            throw new Error('Lock timeout');
          }
        },
        releaseLock: () => {},
      }),
    },
    MailApp: {
      sendEmail: (
        recipient: string,
        subject: string,
        body: string,
        options: Record<string, unknown>
      ) => {
        if (mailAppFailure) {
          mailAppFailure();
        }
        remainingQuota -= 1;
        sentMails.push({ recipient, subject, body, options });
      },
      getRemainingDailyQuota: () => remainingQuota,
    },
    Utilities: {
      base64Decode: (b64: string) => {
        if (!/^[A-Za-z0-9+/=]+$/.test(b64) || b64.length % 4 !== 0) {
          throw new Error('Invalid base64 string');
        }
        return Array.from(Buffer.from(b64, 'base64'));
      },
      newBlob: (bytes: number[], contentType: string, name: string) => {
        const buf = Buffer.from(bytes);
        return {
          getBytes: () => Array.from(buf),
          getContentType: () => contentType,
          getName: () => name,
        };
      },
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (text: string) => ({
        _text: text,
        _mimeType: 'text/plain',
        setMimeType(mime: string) {
          this._mimeType = mime;
          return this;
        },
        getContent() {
          return this._text;
        },
      }),
    },
    Logger: {
      log: (msg: string) => {
        logs.push(String(msg));
      },
    },
  };

  vm.createContext(sandbox);
  vm.runInContext(CODE_GS_SOURCE, sandbox);

  const doPost = sandbox.doPost as (e: unknown) => { getContent: () => string };

  return {
    invokeRaw(rawContents: string | null) {
      const event = rawContents === null ? {} : { postData: { contents: rawContents } };
      const output = doPost(event);
      return JSON.parse(output.getContent()) as Record<string, unknown>;
    },
    invoke(body: unknown) {
      return this.invokeRaw(JSON.stringify(body));
    },
    propsStore,
    cacheStore,
    sentMails,
    logs,
    setMailAppFailure(fn) {
      mailAppFailure = fn;
    },
    setLockFailure(shouldThrow) {
      lockShouldFail = shouldThrow;
    },
  };
}

test('1 & 2. registration_received with instance-scoped eventId sends once and suppresses duplicate retry', () => {
  const h = createAppsScriptHarness();
  const instanceId = 'REGI_111122223333444455556666';
  const eventId = buildRegistrationReceivedEventId({
    id: 'AICONDD001',
    registrationId: 'AICONDD001',
    registrationInstanceId: instanceId,
  });

  const payload = {
    token: 'test-secret-phase2-token',
    action: 'registration_received',
    eventId,
    sourceInstanceId: instanceId,
    instanceType: 'registration',
    to: 'participant@example.edu',
    cc: 'org.secy.cp@srmist.edu.in',
    subject: 'SRMCON 2027 Registration Received',
    htmlBody: '<p>Received</p>',
    textBody: 'Received',
  };

  const first = h.invoke(payload);
  assert.equal(first.success, true);
  assert.equal(first.status, 'SENT');
  assert.equal(first.duplicate, false);
  assert.equal(first.alreadySent, false);
  assert.equal(first.mailAppSent, true);
  assert.equal(first.eventId, eventId);
  assert.equal(first.sourceInstanceId, instanceId);
  assert.equal(first.instanceType, 'registration');
  assert.equal(h.sentMails.length, 1);

  const propKey = `SENT_EVENT_${eventId}`;
  assert.ok(h.propsStore.get(propKey));
  assert.ok(h.cacheStore.get(propKey));

  // Repeat same eventId -> suppressed without sending second email
  const retry = h.invoke(payload);
  assert.equal(retry.success, true);
  assert.equal(retry.status, 'DUPLICATE_SUPPRESSED');
  assert.equal(retry.duplicate, true);
  assert.equal(retry.alreadySent, true);
  assert.equal(retry.duplicatePrevented, true);
  assert.equal(retry.mailAppSent, false);
  assert.equal(retry.sentAt, first.sentAt);
  assert.equal(h.sentMails.length, 1);
});

test('3. Reused sequential ID AICONDD001 with new REGI token sends cleanly without colliding', () => {
  const h = createAppsScriptHarness();
  const oldInst = 'REGI_AAAA0000BBBB1111CCCC2222';
  const newInst = 'REGI_DDDD3333EEEE4444FFFF5555';

  const oldEventId = buildRegistrationReceivedEventId({
    id: 'AICONDD001',
    registrationInstanceId: oldInst,
  });
  const newEventId = buildRegistrationReceivedEventId({
    id: 'AICONDD001',
    registrationInstanceId: newInst,
  });

  const res1 = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'registration_received',
    eventId: oldEventId,
    sourceInstanceId: oldInst,
    instanceType: 'registration',
    to: 'old.trial@example.edu',
    subject: 'Trial Registration',
    textBody: 'Trial',
  });
  assert.equal(res1.status, 'SENT');

  const res2 = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'registration_received',
    eventId: newEventId,
    sourceInstanceId: newInst,
    instanceType: 'registration',
    to: 'genuine.user@example.edu',
    subject: 'Genuine Registration',
    textBody: 'Genuine',
  });
  assert.equal(res2.success, true);
  assert.equal(res2.status, 'SENT');
  assert.equal(res2.duplicate, false);
  assert.equal(h.sentMails.length, 2);
  assert.ok(h.propsStore.has(`SENT_EVENT_${oldEventId}`));
  assert.ok(h.propsStore.has(`SENT_EVENT_${newEventId}`));
});

test('4 & 5. registration_confirmation sends with valid PDF and rejects missing/invalid PDF without writing SENT_EVENT', () => {
  const h = createAppsScriptHarness();
  const instanceId = 'REGI_999988887777666655554444';
  const eventId = buildRegistrationConfirmedEventId({
    id: 'AICONDD002',
    registrationInstanceId: instanceId,
  });

  // Missing attachment
  const missingPdf = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'registration_confirmation',
    eventId,
    sourceInstanceId: instanceId,
    instanceType: 'registration',
    to: 'delegate@example.edu',
    subject: 'Registration Confirmed',
    textBody: 'Confirmed',
  });
  assert.equal(missingPdf.success, false);
  assert.equal(missingPdf.status, 'FAILED');
  assert.equal(h.sentMails.length, 0);
  assert.equal(h.propsStore.has(`SENT_EVENT_${eventId}`), false);

  // Invalid non-%PDF- attachment
  const invalidPdf = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'registration_confirmation',
    eventId,
    sourceInstanceId: instanceId,
    instanceType: 'registration',
    to: 'delegate@example.edu',
    subject: 'Registration Confirmed',
    textBody: 'Confirmed',
    attachment: {
      filename: 'SRMCON_2027_Pass.pdf',
      mimeType: 'application/pdf',
      base64: INVALID_NON_PDF_BASE64,
    },
  });
  assert.equal(invalidPdf.success, false);
  assert.equal(invalidPdf.status, 'FAILED');
  assert.equal(h.sentMails.length, 0);
  assert.equal(h.propsStore.has(`SENT_EVENT_${eventId}`), false);

  // Valid PDF attachment succeeds after earlier invalid failures
  const validSend = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'registration_confirmation',
    eventId,
    sourceInstanceId: instanceId,
    instanceType: 'registration',
    to: 'delegate@example.edu',
    subject: 'Registration Confirmed',
    textBody: 'Confirmed',
    attachment: {
      filename: 'SRMCON_2027_Pass_AICONDD002.pdf',
      mimeType: 'application/pdf',
      base64: VALID_PDF_BASE64,
    },
  });
  assert.equal(validSend.success, true);
  assert.equal(validSend.status, 'SENT');
  assert.equal(validSend.blobCreated, true);
  assert.equal(validSend.attachmentCount, 1);
  assert.equal(h.sentMails.length, 1);
  assert.ok(h.propsStore.has(`SENT_EVENT_${eventId}`));
});

test('6 & 7. abstract_confirmation and abstract_acceptance with PDF send once and suppress retries', () => {
  const h = createAppsScriptHarness();
  const absInstance = 'ABSI_ABCDEF0123456789ABCDEF01';

  const submittedEventId = buildAbstractSubmittedEventId({
    id: 'AICONDD-ABS-001',
    abstractInstanceId: absInstance,
  });
  const acceptedEventId = buildAbstractAcceptedEventId({
    id: 'AICONDD-ABS-001',
    abstractInstanceId: absInstance,
  });

  const subRes = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'abstract_confirmation',
    eventId: submittedEventId,
    sourceInstanceId: absInstance,
    instanceType: 'abstract',
    to: 'author@example.edu',
    subject: 'Abstract Received',
    textBody: 'Abstract acknowledgement',
    attachment: {
      filename: 'Abstract_Acknowledgement.pdf',
      mimeType: 'application/pdf',
      base64: VALID_PDF_BASE64,
    },
  });
  assert.equal(subRes.status, 'SENT');

  const subDup = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'abstract_confirmation',
    eventId: submittedEventId,
    sourceInstanceId: absInstance,
    instanceType: 'abstract',
    to: 'author@example.edu',
    subject: 'Abstract Received',
    textBody: 'Abstract acknowledgement',
    attachment: {
      filename: 'Abstract_Acknowledgement.pdf',
      mimeType: 'application/pdf',
      base64: VALID_PDF_BASE64,
    },
  });
  assert.equal(subDup.status, 'DUPLICATE_SUPPRESSED');

  const accRes = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'abstract_acceptance',
    eventId: acceptedEventId,
    sourceInstanceId: absInstance,
    instanceType: 'abstract',
    to: 'author@example.edu',
    subject: 'Abstract Accepted',
    textBody: 'Abstract accepted',
    attachment: {
      filename: 'Abstract_Acceptance.pdf',
      mimeType: 'application/pdf',
      base64: VALID_PDF_BASE64,
    },
  });
  assert.equal(accRes.status, 'SENT');

  const accDup = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'abstract_acceptance',
    eventId: acceptedEventId,
    sourceInstanceId: absInstance,
    instanceType: 'abstract',
    to: 'author@example.edu',
    subject: 'Abstract Accepted',
    textBody: 'Abstract accepted',
    attachment: {
      filename: 'Abstract_Acceptance.pdf',
      mimeType: 'application/pdf',
      base64: VALID_PDF_BASE64,
    },
  });
  assert.equal(accDup.status, 'DUPLICATE_SUPPRESSED');
  assert.equal(h.sentMails.length, 2);
});

test('8 & 9. presentation_allocation with ALCI token sends once, suppresses duplicate retry, and allows reallocation with new ALCI token', () => {
  const h = createAppsScriptHarness();
  const alci1 = 'ALCI_1111AAAA2222BBBB3333CCCC';
  const alci2 = 'ALCI_4444DDDD5555EEEE6666FFFF';

  const eventId1 = buildAllocationEmailEventIdCanonical(
    { allocationId: 'AICONDD-OR-2027-001', allocationInstanceId: alci1 },
    1
  );
  const eventId2 = buildAllocationEmailEventIdCanonical(
    { allocationId: 'AICONDD-OR-2027-001', allocationInstanceId: alci2 },
    1
  );

  const allocSend1 = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'presentation_allocation',
    eventId: eventId1,
    sourceInstanceId: alci1,
    instanceType: 'allocation',
    to: 'presenter@example.edu',
    subject: 'Presentation Allocation Confirmed',
    textBody: 'Oral presentation allocated',
    attachment: {
      filename: 'Allocation_Letter_1.pdf',
      mimeType: 'application/pdf',
      base64: VALID_PDF_BASE64,
    },
  });
  assert.equal(allocSend1.status, 'SENT');
  assert.equal(allocSend1.sourceInstanceId, alci1);
  assert.equal(allocSend1.instanceType, 'allocation');

  // Same allocation duplicate retry suppressed
  const allocDup = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'presentation_allocation',
    eventId: eventId1,
    sourceInstanceId: alci1,
    instanceType: 'allocation',
    to: 'presenter@example.edu',
    subject: 'Presentation Allocation Confirmed',
    textBody: 'Oral presentation allocated',
    attachment: {
      filename: 'Allocation_Letter_1.pdf',
      mimeType: 'application/pdf',
      base64: VALID_PDF_BASE64,
    },
  });
  assert.equal(allocDup.status, 'DUPLICATE_SUPPRESSED');

  // Reallocation (same sequential allocationId, new ALCI token) succeeds cleanly
  const allocSend2 = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'presentation_allocation',
    eventId: eventId2,
    sourceInstanceId: alci2,
    instanceType: 'allocation',
    to: 'presenter@example.edu',
    subject: 'Updated Presentation Allocation',
    textBody: 'Reallocated presentation slot',
    attachment: {
      filename: 'Allocation_Letter_2.pdf',
      mimeType: 'application/pdf',
      base64: VALID_PDF_BASE64,
    },
  });
  assert.equal(allocSend2.status, 'SENT');
  assert.equal(allocSend2.sourceInstanceId, alci2);
  assert.equal(h.sentMails.length, 2);
});

test('10. Failed MailApp.sendEmail does not persist SENT_EVENT_* and allows retry to succeed', () => {
  const h = createAppsScriptHarness();
  const instanceId = 'REGI_777766665555444433332222';
  const eventId = buildRegistrationReceivedEventId({
    id: 'AICONDD005',
    registrationInstanceId: instanceId,
  });

  h.setMailAppFailure(() => {
    throw new Error('Quota or transient SMTP failure');
  });

  const failed = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'registration_received',
    eventId,
    sourceInstanceId: instanceId,
    instanceType: 'registration',
    to: 'retry.user@example.edu',
    subject: 'Registration Received',
    textBody: 'Hello',
  });
  assert.equal(failed.success, false);
  assert.equal(failed.status, 'FAILED');
  assert.equal(h.propsStore.has(`SENT_EVENT_${eventId}`), false);
  assert.equal(h.cacheStore.has(`SENT_EVENT_${eventId}`), false);
  assert.equal(h.sentMails.length, 0);

  // Clear failure and retry
  h.setMailAppFailure(null);
  const retried = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'registration_received',
    eventId,
    sourceInstanceId: instanceId,
    instanceType: 'registration',
    to: 'retry.user@example.edu',
    subject: 'Registration Received',
    textBody: 'Hello',
  });
  assert.equal(retried.success, true);
  assert.equal(retried.status, 'SENT');
  assert.equal(h.sentMails.length, 1);
  assert.ok(h.propsStore.has(`SENT_EVENT_${eventId}`));
});

test('11. Invalid or missing token fails authentication and sends no email', () => {
  const h = createAppsScriptHarness();
  const instanceId = 'REGI_123412341234123412341234';
  const eventId = buildRegistrationReceivedEventId({
    id: 'AICONDD006',
    registrationInstanceId: instanceId,
  });

  const missingToken = h.invoke({
    action: 'registration_received',
    eventId,
    to: 'user@example.edu',
    subject: 'Test',
  });
  assert.equal(missingToken.success, false);
  assert.equal(missingToken.authenticated, false);
  assert.equal(missingToken.status, 'FAILED');

  const wrongToken = h.invoke({
    token: 'wrong-secret',
    action: 'registration_received',
    eventId,
    to: 'user@example.edu',
    subject: 'Test',
  });
  assert.equal(wrongToken.success, false);
  assert.equal(wrongToken.authenticated, false);
  assert.equal(wrongToken.status, 'FAILED');
  assert.equal(h.sentMails.length, 0);
});

test('12. Malformed or mismatched eventId / instanceId returns validation failure without sending', () => {
  const h = createAppsScriptHarness();

  const cases = [
    // Bad eventId characters
    {
      action: 'registration_received',
      eventId: 'BAD EVENT ID WITH SPACES!',
      to: 'user@example.edu',
      subject: 'Test',
    },
    // Empty instance token after __
    {
      action: 'registration_received',
      eventId: 'EMAIL_REG_RECEIVED_AICONDD001__',
      to: 'user@example.edu',
      subject: 'Test',
    },
    // Wrong prefix (ABSI in registration eventId)
    {
      action: 'registration_received',
      eventId: 'EMAIL_REG_RECEIVED_AICONDD001__ABSI_111122223333444455556666',
      to: 'user@example.edu',
      subject: 'Test',
    },
    // Mismatched sourceInstanceId vs embedded token
    {
      action: 'registration_received',
      eventId: 'EMAIL_REG_RECEIVED_AICONDD001__REGI_111122223333444455556666',
      sourceInstanceId: 'REGI_999999999999999999999999',
      instanceType: 'registration',
      to: 'user@example.edu',
      subject: 'Test',
    },
    // Mismatched instanceType vs action/eventId
    {
      action: 'registration_received',
      eventId: 'EMAIL_REG_RECEIVED_AICONDD001__REGI_111122223333444455556666',
      sourceInstanceId: 'REGI_111122223333444455556666',
      instanceType: 'abstract',
      to: 'user@example.edu',
      subject: 'Test',
    },
    // Action mismatch with eventId prefix
    {
      action: 'registration_confirmation',
      eventId: 'EMAIL_REG_RECEIVED_AICONDD001__REGI_111122223333444455556666',
      sourceInstanceId: 'REGI_111122223333444455556666',
      instanceType: 'registration',
      to: 'user@example.edu',
      subject: 'Test',
      attachment: {
        filename: 'pass.pdf',
        mimeType: 'application/pdf',
        base64: VALID_PDF_BASE64,
      },
    },
  ];

  for (const c of cases) {
    const res = h.invoke({ token: 'test-secret-phase2-token', ...c });
    assert.equal(res.success, false, `Expected failure for eventId=${c.eventId}`);
    assert.equal(res.status, 'FAILED');
  }
  assert.equal(h.sentMails.length, 0);
});

test('13. CC behaviour preserves configured CC, respects explicit valid CC, and suppresses self-CC', () => {
  // Case A: Explicit valid CC provided when EMAIL_CC_ADDRESS is unset -> preserved, NOT overwritten by default
  const hNoConfiguredCc = createAppsScriptHarness({
    VERCEL_EMAIL_SECRET: 'test-secret-phase2-token',
  });
  const regInstA = 'REGI_CAFE1111CAFE2222CAFE3333';
  const resA = hNoConfiguredCc.invoke({
    token: 'test-secret-phase2-token',
    action: 'registration_received',
    eventId: buildRegistrationReceivedEventId({ id: 'AICONDD010', registrationInstanceId: regInstA }),
    sourceInstanceId: regInstA,
    instanceType: 'registration',
    to: 'participant@example.edu',
    cc: 'cochair@srmist.edu.in',
    subject: 'Registration Done',
    textBody: 'Done',
  });
  assert.equal(resA.status, 'SENT');
  assert.equal(hNoConfiguredCc.sentMails[0].options.cc, 'cochair@srmist.edu.in');

  // Case B: EMAIL_CC_ADDRESS configured AND explicit valid CC supplied -> both preserved cleanly
  const hWithConfiguredCc = createAppsScriptHarness();
  const regInstB = 'REGI_BEEF1111BEEF2222BEEF3333';
  const resB = hWithConfiguredCc.invoke({
    token: 'test-secret-phase2-token',
    action: 'registration_received',
    eventId: buildRegistrationReceivedEventId({ id: 'AICONDD011', registrationInstanceId: regInstB }),
    sourceInstanceId: regInstB,
    instanceType: 'registration',
    to: 'participant@example.edu',
    cc: 'cochair@srmist.edu.in',
    subject: 'Registration Done',
    textBody: 'Done',
  });
  assert.equal(resB.status, 'SENT');
  assert.equal(
    hWithConfiguredCc.sentMails[0].options.cc,
    'cochair@srmist.edu.in, org.secy.cp@srmist.edu.in'
  );

  // Case C: Self-CC skipped if participant equals configured CC
  const regInstC = 'REGI_DEAD1111DEAD2222DEAD3333';
  const resC = hWithConfiguredCc.invoke({
    token: 'test-secret-phase2-token',
    action: 'registration_received',
    eventId: buildRegistrationReceivedEventId({ id: 'AICONDD012', registrationInstanceId: regInstC }),
    sourceInstanceId: regInstC,
    instanceType: 'registration',
    to: 'org.secy.cp@srmist.edu.in',
    cc: 'org.secy.cp@srmist.edu.in',
    subject: 'Self Test',
    textBody: 'Self',
  });
  assert.equal(resC.status, 'SENT');
  assert.equal(hWithConfiguredCc.sentMails[1].options.cc, undefined);
});

test('14. Health endpoint preserves full compatibility fields', () => {
  const h = createAppsScriptHarness();
  const res = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'health',
  });

  assert.equal(res.success, true);
  assert.equal(res.service, 'SRMCOP Conference Email Service');
  assert.ok(typeof res.version === 'string' && res.version.length > 0);
  assert.equal(res.attachmentSupported, true);
  assert.equal(res.presentationAllocationSupported, true);
  assert.deepEqual(res.supportedActions, [
    'health',
    'registration_received',
    'registration_confirmation',
    'abstract_confirmation',
    'abstract_acceptance',
    'presentation_allocation',
  ]);
  assert.equal(res.defaultCcEmail, 'org.secy.cp@srmist.edu.in');
  assert.equal(typeof res.remainingQuota, 'number');
});

test('15. Trial cleanup supports safe dry-run preview and selective deletion while preserving secrets and non-trial events', () => {
  const trialRegEvent = 'EMAIL_REG_RECEIVED_AICONDD001';
  const trialAbsEvent = 'EMAIL_ABS_SUBMITTED_AICONDD-ABS-001';
  const genuineEvent = 'EMAIL_REG_RECEIVED_AICONDD001__REGI_GENUINE1234567890ABCDEF';

  const h = createAppsScriptHarness({
    VERCEL_EMAIL_SECRET: 'test-secret-phase2-token',
    EMAIL_CC_ADDRESS: 'org.secy.cp@srmist.edu.in',
    [`SENT_EVENT_${trialRegEvent}`]: '2026-11-23T03:16:14.000Z',
    [`SENT_EVENT_${trialAbsEvent}`]: '2026-11-23T04:00:00.000Z',
    [`SENT_EVENT_${genuineEvent}`]: '2026-11-27T05:00:00.000Z',
    CUSTOM_APP_CONFIG: 'keep-me',
  });
  h.cacheStore.set(`SENT_EVENT_${trialRegEvent}`, '2026-11-23T03:16:14.000Z');
  h.cacheStore.set(`SENT_EVENT_${genuineEvent}`, '2026-11-27T05:00:00.000Z');

  // Dry run preview deletes nothing
  const dryRunRes = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'cleanup_trial_sent_events',
    dryRun: true,
    targetEventIds: [trialRegEvent, trialAbsEvent],
  });
  assert.equal(dryRunRes.success, true);
  assert.equal(dryRunRes.status, 'DRY_RUN');
  assert.equal(dryRunRes.dryRun, true);
  assert.equal(dryRunRes.matchedCount, 2);
  assert.equal(dryRunRes.deletedCount, 0);
  assert.ok(h.propsStore.has(`SENT_EVENT_${trialRegEvent}`));
  assert.ok(h.propsStore.has(`SENT_EVENT_${trialAbsEvent}`));
  assert.ok(h.propsStore.has(`SENT_EVENT_${genuineEvent}`));

  // Live cleanup without confirmCleanup=true is rejected
  const unconfirmedRes = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'cleanup_trial_sent_events',
    dryRun: false,
    targetEventIds: [trialRegEvent],
  });
  assert.equal(unconfirmedRes.success, false);
  assert.equal(unconfirmedRes.status, 'FAILED');
  assert.ok(h.propsStore.has(`SENT_EVENT_${trialRegEvent}`));

  // Confirmed selective cleanup removes only specified trial events + cache entries
  const cleanRes = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'cleanup_trial_sent_events',
    dryRun: false,
    confirmCleanup: true,
    targetEventIds: [trialRegEvent, trialAbsEvent],
  });
  assert.equal(cleanRes.success, true);
  assert.equal(cleanRes.status, 'CLEANED');
  assert.equal(cleanRes.deletedCount, 2);
  assert.equal(h.propsStore.has(`SENT_EVENT_${trialRegEvent}`), false);
  assert.equal(h.propsStore.has(`SENT_EVENT_${trialAbsEvent}`), false);
  assert.equal(h.cacheStore.has(`SENT_EVENT_${trialRegEvent}`), false);

  // Reserved secrets, custom props, and genuine event entries are untouched
  assert.equal(h.propsStore.get('VERCEL_EMAIL_SECRET'), 'test-secret-phase2-token');
  assert.equal(h.propsStore.get('EMAIL_CC_ADDRESS'), 'org.secy.cp@srmist.edu.in');
  assert.equal(h.propsStore.get('CUSTOM_APP_CONFIG'), 'keep-me');
  assert.ok(h.propsStore.has(`SENT_EVENT_${genuineEvent}`));
  assert.ok(h.cacheStore.has(`SENT_EVENT_${genuineEvent}`));
});

test('Lock contention failure and audit log sanitization never leak secrets or raw recipient PII', () => {
  const h = createAppsScriptHarness();
  const instanceId = 'REGI_555544443333222211110000';
  const eventId = buildRegistrationReceivedEventId({
    id: 'AICONDD099',
    registrationInstanceId: instanceId,
  });

  // Lock timeout returns FAILED without writing SENT_EVENT_*
  h.setLockFailure(true);
  const lockedOut = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'registration_received',
    eventId,
    sourceInstanceId: instanceId,
    instanceType: 'registration',
    to: 'private.delegate@example.edu',
    subject: 'Registration Received',
    textBody: 'Body',
  });
  assert.equal(lockedOut.success, false);
  assert.equal(lockedOut.status, 'FAILED');
  assert.equal(h.propsStore.has(`SENT_EVENT_${eventId}`), false);

  // MailApp error containing secret gets redacted in logs & error output
  h.setLockFailure(false);
  h.setMailAppFailure(() => {
    throw new Error('Upstream rejected token test-secret-phase2-token unexpectedly');
  });
  const leakedErrRes = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'registration_received',
    eventId,
    sourceInstanceId: instanceId,
    instanceType: 'registration',
    to: 'private.delegate@example.edu',
    subject: 'Registration Received',
    textBody: 'Body',
  });
  assert.equal(leakedErrRes.status, 'FAILED');
  assert.equal(String(leakedErrRes.error).includes('test-secret-phase2-token'), false);
  assert.ok(String(leakedErrRes.error).includes('[REDACTED]'));

  // Successful send audit logs exclude token, raw PDF base64, and raw recipient email
  h.setMailAppFailure(null);
  const okRes = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'registration_received',
    eventId,
    sourceInstanceId: instanceId,
    instanceType: 'registration',
    to: 'private.delegate@example.edu',
    subject: 'Registration Received',
    textBody: 'Body',
  });
  assert.equal(okRes.status, 'SENT');

  const combinedLogs = h.logs.join('\n');
  assert.equal(combinedLogs.includes('test-secret-phase2-token'), false);
  assert.equal(combinedLogs.includes('private.delegate@example.edu'), false);
  assert.equal(combinedLogs.includes(VALID_PDF_BASE64), false);
  assert.ok(combinedLogs.includes(`eventId=${eventId}`));
  assert.ok(combinedLogs.includes('outcome=SENT'));
});

test('Backward compatibility supports legacy eventIds, EMAIL_TEST_ mode, and allocation abstract_acceptance fallback', () => {
  const h = createAppsScriptHarness();

  // Legacy eventId without __<INSTANCE_ID>
  const legacyRes = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'registration_received',
    eventId: 'EMAIL_REG_RECEIVED_AICONDD001',
    to: 'legacy.user@example.edu',
    subject: 'Legacy Registration Received',
    textBody: 'Legacy ok',
  });
  assert.equal(legacyRes.status, 'SENT');

  // Admin test mode eventId
  const testModeRes = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'registration_confirmation',
    eventId: 'EMAIL_TEST_REGISTRATION_CONFIRMATION_1764240000000',
    to: 'admin.test@example.edu',
    subject: 'Test Confirmation',
    textBody: 'Test ok',
    attachment: {
      filename: 'test_pass.pdf',
      mimeType: 'application/pdf',
      base64: VALID_PDF_BASE64,
    },
  });
  assert.equal(testModeRes.status, 'SENT');

  // Allocation fallback using action='abstract_acceptance' with ALCI eventId & instanceType='allocation'
  const alci = 'ALCI_ABCD1234EFGH5678IJKL9012';
  const allocEventId = buildAllocationEmailEventIdCanonical(
    { allocationId: 'AICONDD-PO-2027-001', allocationInstanceId: alci },
    1
  );
  const fallbackRes = h.invoke({
    token: 'test-secret-phase2-token',
    action: 'abstract_acceptance',
    eventId: allocEventId,
    sourceInstanceId: alci,
    instanceType: 'allocation',
    to: 'poster.author@example.edu',
    subject: 'Poster Allocation',
    textBody: 'Poster allocated',
    attachment: {
      filename: 'Allocation.pdf',
      mimeType: 'application/pdf',
      base64: VALID_PDF_BASE64,
    },
  });
  assert.equal(fallbackRes.status, 'SENT');
  assert.equal(fallbackRes.sourceInstanceId, alci);
  assert.equal(fallbackRes.instanceType, 'allocation');
  assert.equal(h.sentMails.length, 3);
});

