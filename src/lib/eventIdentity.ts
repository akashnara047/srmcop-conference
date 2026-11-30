/**
 * Permanent Email & Record Instance Identity Utilities (SRMCON 2027)
 *
 * Separates immutable record-instance identity from public sequential IDs:
 *   - Public sequential IDs (`AICONDD001`, `AICONDD-ABS-001`, `AICONDD-OR-2027-001`, etc.)
 *     retain their exact human-facing formats.
 *   - Immutable instance IDs (`REGI_...`, `ABSI_...`, `ALCI_...`) uniquely identify a single
 *     persisted record/allocation instance across counter resets.
 *   - Email event IDs combine event type, sequential key, and immutable instance ID so retries
 *     preserve the exact same event identity while post-reset sequential ID reuse produces
 *     a brand-new event identity.
 *   - Legacy records lacking an instance ID fall back cleanly to legacy event IDs.
 */

export type InstanceIdPrefix = 'REGI' | 'ABSI' | 'ALCI';

export const REGISTRATION_INSTANCE_PREFIX: InstanceIdPrefix = 'REGI';
export const ABSTRACT_INSTANCE_PREFIX: InstanceIdPrefix = 'ABSI';
export const ALLOCATION_INSTANCE_PREFIX: InstanceIdPrefix = 'ALCI';

// Matches uppercase alphanumeric/hyphen/underscore instance tokens (e.g. REGI_9F4C2A1B8E0D7C6A5B31E204)
const VALID_INSTANCE_ID_REGEX = /^[A-Z0-9][A-Z0-9_-]{7,63}$/;

// Shared regex with Firestore `isValidId` and `/api/email/*` `VALID_ID_REGEX`
export const VALID_EMAIL_EVENT_ID_REGEX = /^[a-zA-Z0-9_\-]{3,128}$/;

function generateRandomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  const cryptoApi = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;

  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes);
  } else if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    const rawHex = cryptoApi.randomUUID().replace(/-/g, '').toUpperCase();
    return rawHex.slice(0, byteLength * 2).padEnd(byteLength * 2, '0');
  } else {
    // Non-crypto fallback only for constrained runtimes lacking Web Crypto
    for (let i = 0; i < byteLength; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }

  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex.toUpperCase();
}

export function generateInstanceId(prefix: InstanceIdPrefix): string {
  // 12 random bytes = 24 uppercase hex characters = 96 bits of entropy
  // Combined with prefix: e.g. REGI_9F4C2A1B8E0D7C6A5B31E204 (29 chars total)
  return `${prefix}_${generateRandomHex(12)}`;
}

export function generateRegistrationInstanceId(): string {
  return generateInstanceId(REGISTRATION_INSTANCE_PREFIX);
}

export function generateAbstractInstanceId(): string {
  return generateInstanceId(ABSTRACT_INSTANCE_PREFIX);
}

export function generateAllocationInstanceId(): string {
  return generateInstanceId(ALLOCATION_INSTANCE_PREFIX);
}

export function normalizeInstanceId(value?: string | null): string {
  if (typeof value !== 'string') return '';
  const normalized = value.trim().toUpperCase();
  if (!normalized || !VALID_INSTANCE_ID_REGEX.test(normalized)) {
    return '';
  }
  return normalized;
}

function normalizeSeqKey(value?: string | null): string {
  if (typeof value !== 'string') return '';
  return value.trim().toUpperCase();
}

export interface RegistrationIdentityInput {
  id?: string | null;
  registrationId?: string | null;
  registrationInstanceId?: string | null;
}

export interface AbstractIdentityInput {
  id?: string | null;
  abstractInstanceId?: string | null;
}

export interface AllocationHistoryIdentityInput {
  allocationId?: string | null;
  allocationInstanceId?: string | null;
  status?: string;
}

export interface AllocationIdentityInput {
  allocationId?: string | null;
  presentationAllocationId?: string | null;
  allocationInstanceId?: string | null;
  allocationHistory?: AllocationHistoryIdentityInput[] | null;
}

function resolveRegistrationIdentity(
  target: string | RegistrationIdentityInput
): { regKey: string; instanceId: string } {
  if (typeof target === 'string') {
    return { regKey: normalizeSeqKey(target), instanceId: '' };
  }
  const regKey = normalizeSeqKey(target.registrationId || target.id);
  const instanceId = normalizeInstanceId(target.registrationInstanceId);
  return { regKey, instanceId };
}

function resolveAbstractIdentity(
  target: string | AbstractIdentityInput
): { absKey: string; instanceId: string } {
  if (typeof target === 'string') {
    return { absKey: normalizeSeqKey(target), instanceId: '' };
  }
  const absKey = normalizeSeqKey(target.id);
  const instanceId = normalizeInstanceId(target.abstractInstanceId);
  return { absKey, instanceId };
}

export function resolveAllocationInstanceIdForRecord(
  target: string | AllocationIdentityInput,
  explicitAllocationId?: string | null
): string {
  if (typeof target === 'string') return '';

  const direct = normalizeInstanceId(target.allocationInstanceId);
  const allocKey = normalizeSeqKey(
    explicitAllocationId || target.allocationId || target.presentationAllocationId
  );

  // If checking the currently active allocation and direct allocationInstanceId is present, use it
  const activeAllocKey = normalizeSeqKey(target.presentationAllocationId || target.allocationId);
  if (direct && (!allocKey || !activeAllocKey || allocKey === activeAllocKey)) {
    return direct;
  }

  // Otherwise look up matching allocationHistory entry (supports historical/superseded allocations cleanly)
  if (Array.isArray(target.allocationHistory) && allocKey) {
    const matched = target.allocationHistory.find(
      (entry) => entry && normalizeSeqKey(entry.allocationId) === allocKey
    );
    const fromHistory = normalizeInstanceId(matched?.allocationInstanceId);
    if (fromHistory) return fromHistory;
  }

  return direct;
}

export function buildRegistrationReceivedEventId(
  target: string | RegistrationIdentityInput
): string {
  const { regKey, instanceId } = resolveRegistrationIdentity(target);
  return instanceId
    ? `EMAIL_REG_RECEIVED_${regKey}__${instanceId}`
    : `EMAIL_REG_RECEIVED_${regKey}`;
}

export function buildRegistrationConfirmedEventId(
  target: string | RegistrationIdentityInput
): string {
  const { regKey, instanceId } = resolveRegistrationIdentity(target);
  return instanceId
    ? `EMAIL_REG_CONFIRMED_${regKey}__${instanceId}`
    : `EMAIL_REG_CONFIRMED_${regKey}`;
}

export function buildAbstractSubmittedEventId(
  target: string | AbstractIdentityInput
): string {
  const { absKey, instanceId } = resolveAbstractIdentity(target);
  return instanceId
    ? `EMAIL_ABS_SUBMITTED_${absKey}__${instanceId}`
    : `EMAIL_ABS_SUBMITTED_${absKey}`;
}

export function buildAbstractAcceptedEventId(
  target: string | AbstractIdentityInput
): string {
  const { absKey, instanceId } = resolveAbstractIdentity(target);
  return instanceId
    ? `EMAIL_ABS_ACCEPTED_${absKey}__${instanceId}`
    : `EMAIL_ABS_ACCEPTED_${absKey}`;
}

export function buildAllocationEmailEventIdCanonical(
  target: string | AllocationIdentityInput,
  attemptNumber = 1,
  explicitInstanceId?: string | null
): string {
  const rawAllocId =
    typeof target === 'string'
      ? target
      : target.allocationId || target.presentationAllocationId || '';
  const cleanAlloc = rawAllocId.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
  const instanceId =
    normalizeInstanceId(explicitInstanceId) || resolveAllocationInstanceIdForRecord(target, rawAllocId);
  const attemptSuffix = attemptNumber <= 1 ? '1' : `R${attemptNumber}`;

  return instanceId
    ? `EMAIL_PRES_ALLOC_${cleanAlloc}__${instanceId}_${attemptSuffix}`
    : `EMAIL_PRES_ALLOC_${cleanAlloc}_${attemptSuffix}`;
}

/**
 * Strips any `__<INSTANCE_ID>` suffix from an event ID suffix (after prefix removal)
 * to recover the base sequential registration or abstract ID.
 * Examples:
 *   "AICONDD001__REGI_9F4C2A1B8E0D7C6A5B31E204" -> "AICONDD001"
 *   "AICONDD001" -> "AICONDD001"
 */
export function extractSequentialIdFromEventSuffix(suffix: string): string {
  const clean = (suffix || '').trim().toUpperCase();
  const sepIdx = clean.indexOf('__');
  return sepIdx >= 0 ? clean.slice(0, sepIdx) : clean;
}

/**
 * Extracts the embedded immutable instance ID from an eventId when present.
 * Works for registration, abstract, and presentation allocation event IDs.
 */
export function extractInstanceIdFromEventId(eventId: string): string | null {
  const clean = (eventId || '').trim().toUpperCase();
  const sepIdx = clean.indexOf('__');
  if (sepIdx < 0) return null;

  const rest = clean.slice(sepIdx + 2);
  if (!rest) return null;

  if (clean.startsWith('EMAIL_PRES_ALLOC_')) {
    const attemptMatch = rest.match(/^(.+)_(?:1|R\d+)$/);
    const candidate = attemptMatch ? attemptMatch[1] : rest;
    return normalizeInstanceId(candidate) || null;
  }

  return normalizeInstanceId(rest) || null;
}

/**
 * Validates whether a supplied presentation allocation eventId belongs to a specific
 * allocationId + optional allocationInstanceId (supporting initial `_1` and retry `_R<n>`).
 */
export function isAllocationEmailEventIdForInstance(
  eventId: string,
  allocationId: string,
  allocationInstanceId?: string | null
): boolean {
  const cleanEventId = (eventId || '').trim().toUpperCase();
  const cleanAlloc = (allocationId || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
  if (!cleanEventId || !cleanAlloc || !VALID_EMAIL_EVENT_ID_REGEX.test(cleanEventId)) {
    return false;
  }

  const normalizedInst = normalizeInstanceId(allocationInstanceId);
  const expectedPrefix = normalizedInst
    ? `EMAIL_PRES_ALLOC_${cleanAlloc}__${normalizedInst}_`
    : `EMAIL_PRES_ALLOC_${cleanAlloc}_`;

  if (!cleanEventId.startsWith(expectedPrefix)) {
    return false;
  }

  const attemptPart = cleanEventId.slice(expectedPrefix.length);
  return /^(?:1|R[1-9]\d*)$/.test(attemptPart);
}
