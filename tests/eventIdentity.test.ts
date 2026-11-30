import test from 'node:test';
import assert from 'node:assert/strict';

import {
  VALID_EMAIL_EVENT_ID_REGEX,
  buildAbstractAcceptedEventId,
  buildAbstractSubmittedEventId,
  buildAllocationEmailEventIdCanonical,
  buildRegistrationConfirmedEventId,
  buildRegistrationReceivedEventId,
  extractInstanceIdFromEventId,
  extractSequentialIdFromEventSuffix,
  generateAbstractInstanceId,
  generateAllocationInstanceId,
  generateRegistrationInstanceId,
  isAllocationEmailEventIdForInstance,
  resolveAllocationInstanceIdForRecord,
} from '../src/lib/eventIdentity.ts';
import {
  findOrphanedFailedEmailLogs,
  getAbstractAcceptedEventId,
  getAbstractSubmittedEventId,
  getRegistrationConfirmedEventId,
  getRegistrationReceivedEventId,
  type EmailLogRecord,
} from '../src/lib/emailService.ts';
import { buildAllocationEmailEventId } from '../src/lib/allocationEmailService.ts';
import { formatAllocationId } from '../src/lib/presentationAllocationService.ts';
import { isAssociatedEmailLog } from '../src/lib/trialResetService.ts';
import type { AbstractRecord, RegistrationRecord } from '../src/lib/managementService.ts';

function makeRegistration(overrides: Partial<RegistrationRecord> = {}): RegistrationRecord {
  return {
    id: 'AICONDD001',
    registrationId: 'AICONDD001',
    fullName: 'Dr. Priya Nair',
    email: 'priya.nair@example.edu',
    mobile: '+919876543210',
    institution: 'SRM College of Pharmacy',
    category: 'Faculty / Academician',
    participationMode: 'Offline (On-site at SRMIST)',
    dietaryPreference: 'Vegetarian',
    transactionReference: 'UTR1234567890',
    paymentStatus: 'Verified',
    registrationStatus: 'Approved',
    createdAt: '2026-11-27T04:00:00.000Z',
    ...overrides,
  };
}

function makeAbstract(overrides: Partial<AbstractRecord> = {}): AbstractRecord {
  return {
    id: 'AICONDD-ABS-001',
    registrationId: 'AICONDD001',
    title: 'AI-Driven Formulation Screening for Lipid Nanoparticles',
    trackId: 'track-01',
    presentationPreference: 'Oral Presentation',
    presentingAuthor: {
      fullName: 'Dr. Priya Nair',
      email: 'priya.nair@example.edu',
    },
    status: 'Accepted',
    createdAt: '2026-11-27T04:10:00.000Z',
    ...overrides,
  };
}

test('generates unique immutable instance IDs with expected prefixes and safe characters', () => {
  const regIds = new Set<string>();
  const absIds = new Set<string>();
  const allocIds = new Set<string>();

  for (let i = 0; i < 200; i += 1) {
    const r = generateRegistrationInstanceId();
    const a = generateAbstractInstanceId();
    const l = generateAllocationInstanceId();

    assert.match(r, /^REGI_[A-F0-9]{24}$/);
    assert.match(a, /^ABSI_[A-F0-9]{24}$/);
    assert.match(l, /^ALCI_[A-F0-9]{24}$/);

    regIds.add(r);
    absIds.add(a);
    allocIds.add(l);
  }

  assert.equal(regIds.size, 200);
  assert.equal(absIds.size, 200);
  assert.equal(allocIds.size, 200);
});

test('preserves public sequential ID formats unchanged', () => {
  assert.equal(formatAllocationId('Oral Presentation', 1), 'AICONDD-OR-2027-001');
  assert.equal(formatAllocationId('Poster Presentation', 12), 'AICONDD-POST-2027-012');
  assert.equal(formatAllocationId('E-Poster Presentation', 7), 'AICONDD-EPOST-2027-007');
});

test('generates instance-scoped email event IDs within Firestore and API limits and keeps retries identical', () => {
  const regInst = generateRegistrationInstanceId();
  const absInst = generateAbstractInstanceId();
  const allocInst = generateAllocationInstanceId();

  const reg = makeRegistration({ registrationInstanceId: regInst });
  const abs = makeAbstract({
    abstractInstanceId: absInst,
    presentationAllocationId: 'AICONDD-EPOST-2027-001',
    officialAllocationCategory: 'E-Poster Presentation',
    allocationStatus: 'Active',
    allocationInstanceId: allocInst,
  });

  const regDone1 = getRegistrationReceivedEventId(reg);
  const regDone2 = getRegistrationReceivedEventId(reg);
  const regConf1 = getRegistrationConfirmedEventId(reg);
  const regConf2 = getRegistrationConfirmedEventId(reg);
  const absSub1 = getAbstractSubmittedEventId(abs);
  const absSub2 = getAbstractSubmittedEventId(abs);
  const absAcc1 = getAbstractAcceptedEventId(abs);
  const absAcc2 = getAbstractAcceptedEventId(abs);
  const allocInitial = buildAllocationEmailEventId(abs, 1);
  const allocRetry = buildAllocationEmailEventId(abs, 2);

  assert.equal(regDone1, `EMAIL_REG_RECEIVED_AICONDD001__${regInst}`);
  assert.equal(regDone1, regDone2);

  assert.equal(regConf1, `EMAIL_REG_CONFIRMED_AICONDD001__${regInst}`);
  assert.equal(regConf1, regConf2);

  assert.equal(absSub1, `EMAIL_ABS_SUBMITTED_AICONDD-ABS-001__${absInst}`);
  assert.equal(absSub1, absSub2);

  assert.equal(absAcc1, `EMAIL_ABS_ACCEPTED_AICONDD-ABS-001__${absInst}`);
  assert.equal(absAcc1, absAcc2);

  assert.equal(allocInitial, `EMAIL_PRES_ALLOC_AICONDD-EPOST-2027-001__${allocInst}_1`);
  assert.equal(allocRetry, `EMAIL_PRES_ALLOC_AICONDD-EPOST-2027-001__${allocInst}_R2`);

  for (const id of [regDone1, regConf1, absSub1, absAcc1, allocInitial, allocRetry]) {
    assert.match(id, VALID_EMAIL_EVENT_ID_REGEX);
    assert.ok(id.length <= 128, `Expected ${id} to be <= 128 chars, got ${id.length}`);
  }
});

test('guarantees distinct event identities when sequential IDs are reused after a counter reset', () => {
  const preResetReg = makeRegistration({
    registrationId: 'AICONDD001',
    registrationInstanceId: generateRegistrationInstanceId(),
  });
  const postResetReg = makeRegistration({
    registrationId: 'AICONDD001',
    registrationInstanceId: generateRegistrationInstanceId(),
  });

  assert.notEqual(
    buildRegistrationReceivedEventId(preResetReg),
    buildRegistrationReceivedEventId(postResetReg)
  );
  assert.notEqual(
    buildRegistrationConfirmedEventId(preResetReg),
    buildRegistrationConfirmedEventId(postResetReg)
  );

  const preResetAbs = makeAbstract({
    id: 'AICONDD-ABS-001',
    abstractInstanceId: generateAbstractInstanceId(),
    presentationAllocationId: 'AICONDD-OR-2027-001',
    allocationInstanceId: generateAllocationInstanceId(),
  });
  const postResetAbs = makeAbstract({
    id: 'AICONDD-ABS-001',
    abstractInstanceId: generateAbstractInstanceId(),
    presentationAllocationId: 'AICONDD-OR-2027-001',
    allocationInstanceId: generateAllocationInstanceId(),
  });

  assert.notEqual(
    buildAbstractSubmittedEventId(preResetAbs),
    buildAbstractSubmittedEventId(postResetAbs)
  );
  assert.notEqual(
    buildAbstractAcceptedEventId(preResetAbs),
    buildAbstractAcceptedEventId(postResetAbs)
  );
  assert.notEqual(
    buildAllocationEmailEventIdCanonical(preResetAbs, 1),
    buildAllocationEmailEventIdCanonical(postResetAbs, 1)
  );
});

test('allocation category re-allocation rotates allocationInstanceId while preserving abstractInstanceId and history', () => {
  const absInst = generateAbstractInstanceId();
  const initialAllocInst = generateAllocationInstanceId();
  const changedAllocInst = generateAllocationInstanceId();

  const updatedAbs = makeAbstract({
    abstractInstanceId: absInst,
    presentationAllocationId: 'AICONDD-POST-2027-001',
    officialAllocationCategory: 'Poster Presentation',
    allocationInstanceId: changedAllocInst,
    allocationHistory: [
      {
        allocationId: 'AICONDD-OR-2027-001',
        allocationInstanceId: initialAllocInst,
        category: 'Oral Presentation',
        status: 'Superseded',
        allocatedAt: '2026-11-27T04:15:00.000Z',
        allocatedBy: 'org.secy.cp@srmist.edu.in',
      },
      {
        allocationId: 'AICONDD-POST-2027-001',
        allocationInstanceId: changedAllocInst,
        category: 'Poster Presentation',
        status: 'Active',
        allocatedAt: '2026-11-27T04:30:00.000Z',
        allocatedBy: 'org.secy.cp@srmist.edu.in',
      },
    ],
  });

  // Abstract acceptance event identity stays pinned to abstractInstanceId
  assert.equal(
    getAbstractAcceptedEventId(updatedAbs),
    `EMAIL_ABS_ACCEPTED_AICONDD-ABS-001__${absInst}`
  );

  // Active and superseded allocations resolve to their distinct allocationInstanceIds
  assert.equal(
    resolveAllocationInstanceIdForRecord(updatedAbs, 'AICONDD-POST-2027-001'),
    changedAllocInst
  );
  assert.equal(
    resolveAllocationInstanceIdForRecord(updatedAbs, 'AICONDD-OR-2027-001'),
    initialAllocInst
  );
  assert.notEqual(
    buildAllocationEmailEventId(updatedAbs, 1),
    buildAllocationEmailEventId('AICONDD-OR-2027-001', 1, initialAllocInst)
  );
});

test('maintains backward-compatible legacy event IDs when instance IDs are absent', () => {
  const legacyReg = makeRegistration({ registrationInstanceId: undefined });
  const legacyAbs = makeAbstract({
    abstractInstanceId: undefined,
    presentationAllocationId: 'AICONDD-OR-2027-001',
    allocationInstanceId: undefined,
  });

  assert.equal(getRegistrationReceivedEventId(legacyReg), 'EMAIL_REG_RECEIVED_AICONDD001');
  assert.equal(getRegistrationConfirmedEventId(legacyReg), 'EMAIL_REG_CONFIRMED_AICONDD001');
  assert.equal(getAbstractSubmittedEventId(legacyAbs), 'EMAIL_ABS_SUBMITTED_AICONDD-ABS-001');
  assert.equal(getAbstractAcceptedEventId(legacyAbs), 'EMAIL_ABS_ACCEPTED_AICONDD-ABS-001');
  assert.equal(buildAllocationEmailEventId(legacyAbs, 1), 'EMAIL_PRES_ALLOC_AICONDD-OR-2027-001_1');

  // Legacy string signature compatibility
  assert.equal(getRegistrationReceivedEventId('AICONDD001'), 'EMAIL_REG_RECEIVED_AICONDD001');
  assert.equal(getAbstractSubmittedEventId('AICONDD-ABS-001'), 'EMAIL_ABS_SUBMITTED_AICONDD-ABS-001');
});

test('validates instance extraction and allocation event ID verification helpers', () => {
  const regInst = generateRegistrationInstanceId();
  const allocInst = generateAllocationInstanceId();

  assert.equal(
    extractSequentialIdFromEventSuffix(`AICONDD001__${regInst}`),
    'AICONDD001'
  );
  assert.equal(extractSequentialIdFromEventSuffix('AICONDD001'), 'AICONDD001');

  assert.equal(
    extractInstanceIdFromEventId(`EMAIL_REG_RECEIVED_AICONDD001__${regInst}`),
    regInst
  );
  assert.equal(
    extractInstanceIdFromEventId(`EMAIL_PRES_ALLOC_AICONDD-OR-2027-001__${allocInst}_R2`),
    allocInst
  );
  assert.equal(extractInstanceIdFromEventId('EMAIL_REG_RECEIVED_AICONDD001'), null);

  assert.equal(
    isAllocationEmailEventIdForInstance(
      `EMAIL_PRES_ALLOC_AICONDD-OR-2027-001__${allocInst}_1`,
      'AICONDD-OR-2027-001',
      allocInst
    ),
    true
  );
  assert.equal(
    isAllocationEmailEventIdForInstance(
      `EMAIL_PRES_ALLOC_AICONDD-OR-2027-001__${allocInst}_R3`,
      'AICONDD-OR-2027-001',
      allocInst
    ),
    true
  );
  // Reject mismatched/legacy format when an allocationInstanceId is present
  assert.equal(
    isAllocationEmailEventIdForInstance(
      'EMAIL_PRES_ALLOC_AICONDD-OR-2027-001_1',
      'AICONDD-OR-2027-001',
      allocInst
    ),
    false
  );
  // Reject swapped instance ID
  assert.equal(
    isAllocationEmailEventIdForInstance(
      `EMAIL_PRES_ALLOC_AICONDD-OR-2027-001__${generateAllocationInstanceId()}_1`,
      'AICONDD-OR-2027-001',
      allocInst
    ),
    false
  );
  // Allow legacy event format when record lacks allocationInstanceId
  assert.equal(
    isAllocationEmailEventIdForInstance(
      'EMAIL_PRES_ALLOC_AICONDD-OR-2027-001_1',
      'AICONDD-OR-2027-001',
      null
    ),
    true
  );
});

test('trialResetService and orphan cleanup recognize both legacy and instance-scoped email logs', () => {
  const regInst = generateRegistrationInstanceId();
  const absInst = generateAbstractInstanceId();
  const allocInst = generateAllocationInstanceId();

  const deletedRegKeys = new Set(['AICONDD001']);
  const deletedAbsKeys = new Set(['AICONDD-ABS-001']);

  assert.equal(
    isAssociatedEmailLog(`EMAIL_REG_RECEIVED_AICONDD001__${regInst}`, {}, deletedRegKeys, deletedAbsKeys),
    true
  );
  assert.equal(
    isAssociatedEmailLog(`EMAIL_ABS_ACCEPTED_AICONDD-ABS-001__${absInst}`, {}, deletedRegKeys, deletedAbsKeys),
    true
  );
  assert.equal(
    isAssociatedEmailLog(`EMAIL_PRES_ALLOC_AICONDD-OR-2027-001__${allocInst}_1`, {}, new Set(), new Set()),
    true
  );
  assert.equal(
    isAssociatedEmailLog('EMAIL_PRES_ALLOC_AICONDD-OR-2027-001_R2', {}, new Set(), new Set()),
    true
  );
  assert.equal(
    isAssociatedEmailLog('EMAIL_TEST_REGISTRATION_RECEIVED_1700000000', {}, deletedRegKeys, deletedAbsKeys),
    false
  );

  const activeReg = makeRegistration({
    id: 'AICONDD002',
    registrationId: 'AICONDD002',
    registrationInstanceId: regInst,
  });
  const orphanEventId = `EMAIL_REG_RECEIVED_AICONDD001__${generateRegistrationInstanceId()}`;
  const activeEventId = getRegistrationReceivedEventId(activeReg);

  const logs: EmailLogRecord[] = [
    {
      id: orphanEventId,
      eventId: orphanEventId,
      type: 'registration_received',
      referenceId: 'AICONDD001',
      registrationId: 'AICONDD001',
      recipient: 'deleted@example.edu',
      subject: 'SRMCON 2027 – Registration Received',
      status: 'Failed',
      attemptCount: 1,
      createdAt: '2026-11-27T04:00:00.000Z',
      lastAttemptedAt: '2026-11-27T04:00:00.000Z',
      sentAt: null,
      error: 'Test failure',
      hasAttachment: false,
      triggeredBy: 'participant_registration_submission',
      timestamp: '2026-11-27T04:00:00.000Z',
    },
    {
      id: activeEventId,
      eventId: activeEventId,
      type: 'registration_received',
      referenceId: 'AICONDD002',
      registrationId: 'AICONDD002',
      recipient: activeReg.email,
      subject: 'SRMCON 2027 – Registration Received',
      status: 'Failed',
      attemptCount: 1,
      createdAt: '2026-11-27T04:00:00.000Z',
      lastAttemptedAt: '2026-11-27T04:00:00.000Z',
      sentAt: null,
      error: 'Active record failure',
      hasAttachment: false,
      triggeredBy: 'participant_registration_submission',
      timestamp: '2026-11-27T04:00:00.000Z',
    },
  ];

  const orphaned = findOrphanedFailedEmailLogs({
    emailLogs: logs,
    registrations: [activeReg],
    abstracts: [],
  });

  assert.equal(orphaned.length, 1);
  assert.equal(orphaned[0].id, orphanEventId);
});
