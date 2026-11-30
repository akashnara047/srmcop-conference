import { auth } from './firebase';
import type { AbstractRecord, RegistrationRecord } from './managementService';
import { generatePresentationAllocationPDFBase64 } from './allocationPdf';
import {
  isAbstractOfficiallyAllocated,
  updateAllocationEmailTracking,
} from './presentationAllocationService';
import {
  buildAllocationEmailEventIdCanonical,
  resolveAllocationInstanceIdForRecord,
  type AllocationIdentityInput,
} from './eventIdentity';

export interface AllocationEmailResult {
  success: boolean;
  status: 'SENT' | 'DUPLICATE_SUPPRESSED' | 'FAILED';
  outcome: 'SENT' | 'DUPLICATE_SUPPRESSED' | 'FAILED';
  newlySent: boolean;
  eventId: string;
  sentAt: string | null;
  historicalSentAt?: string | null;
  duplicatePrevented?: boolean;
  error?: string | null;
}

const inFlightClientDispatches = new Map<string, Promise<AllocationEmailResult>>();

function sanitizeClientError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : fallback;
  const cleaned = raw
    .replace(/https?:\/\/script\.google\.com\/[^\s"']+/gi, '[email-endpoint]')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return fallback;
  return cleaned.length > 350 ? `${cleaned.slice(0, 347)}...` : cleaned;
}

export function buildAllocationEmailEventId(
  allocationIdOrRecord: string | AllocationIdentityInput,
  attemptNumber = 1,
  allocationInstanceId?: string | null
): string {
  return buildAllocationEmailEventIdCanonical(
    allocationIdOrRecord,
    attemptNumber,
    allocationInstanceId
  );
}

export function classifyAllocationEmailApiResponse(params: {
  responseOk: boolean;
  httpStatus: number;
  eventId: string;
  data: Record<string, unknown>;
}): AllocationEmailResult {
  const { responseOk, httpStatus, eventId, data } = params;
  const rawStatus =
    typeof data.status === 'string' ? data.status.trim().toUpperCase() : '';
  const rawOutcome =
    typeof data.outcome === 'string' ? data.outcome.trim().toUpperCase() : '';

  if (
    !responseOk ||
    data.success !== true ||
    rawStatus === 'FAILED' ||
    rawOutcome === 'FAILED'
  ) {
    return {
      success: false,
      status: 'FAILED',
      outcome: 'FAILED',
      newlySent: false,
      eventId,
      sentAt: null,
      historicalSentAt: null,
      duplicatePrevented: false,
      error: sanitizeClientError(
        data.error || data.message || `Email service returned HTTP ${httpStatus}`,
        'Failed to send Official Presentation Allocation Confirmation email.'
      ),
    };
  }

  const isDuplicateSuppressed =
    rawStatus === 'DUPLICATE_SUPPRESSED' ||
    rawOutcome === 'DUPLICATE_SUPPRESSED' ||
    rawStatus === 'ALREADY SENT' ||
    rawStatus === 'ALREADY_SENT' ||
    rawOutcome === 'ALREADY SENT' ||
    rawOutcome === 'ALREADY_SENT' ||
    data.duplicatePrevented === true ||
    data.alreadySent === true ||
    data.duplicate === true ||
    data.newlySent === false ||
    data.mailAppSent === false;

  if (isDuplicateSuppressed) {
    const historicalSentAt =
      typeof data.historicalSentAt === 'string' && data.historicalSentAt.trim()
        ? data.historicalSentAt.trim()
        : typeof data.sentAt === 'string' && data.sentAt.trim()
        ? data.sentAt.trim()
        : null;
    const parsedHistMs = historicalSentAt ? Date.parse(historicalSentAt) : NaN;
    return {
      success: true,
      status: 'DUPLICATE_SUPPRESSED',
      outcome: 'DUPLICATE_SUPPRESSED',
      newlySent: false,
      eventId,
      sentAt: null,
      historicalSentAt,
      duplicatePrevented: true,
      error: historicalSentAt
        ? `Duplicate suppressed by email service (earlier dispatch at ${
            Number.isFinite(parsedHistMs)
              ? new Date(parsedHistMs).toLocaleString('en-IN')
              : historicalSentAt
          }). No new email sent.`
        : 'Duplicate suppressed by email service. No new email sent.',
    };
  }

  const hasExplicitSentStatus = rawStatus === 'SENT' || rawOutcome === 'SENT';
  const hasConflictingStatusOrOutcome =
    (rawStatus !== '' && rawStatus !== 'SENT') ||
    (rawOutcome !== '' && rawOutcome !== 'SENT');
  const isConfirmedFreshSend =
    hasExplicitSentStatus &&
    !hasConflictingStatusOrOutcome &&
    data.newlySent === true &&
    data.mailAppSent === true;

  if (!isConfirmedFreshSend) {
    return {
      success: false,
      status: 'FAILED',
      outcome: 'FAILED',
      newlySent: false,
      eventId,
      sentAt: null,
      historicalSentAt: null,
      duplicatePrevented: false,
      error: sanitizeClientError(
        data.error ||
          data.message ||
          `Allocation email service did not confirm a fresh MailApp dispatch (status=${
            rawStatus || 'missing'
          }, outcome=${rawOutcome || 'missing'}, newlySent=${String(
            data.newlySent ?? 'missing'
          )}, mailAppSent=${String(data.mailAppSent ?? 'missing')}).`,
        'Allocation email service did not confirm fresh dispatch.'
      ),
    };
  }

  const confirmedSentAt =
    typeof data.sentAt === 'string' && data.sentAt.trim()
      ? data.sentAt.trim()
      : null;

  return {
    success: true,
    status: 'SENT',
    outcome: 'SENT',
    newlySent: true,
    eventId,
    sentAt: confirmedSentAt,
    historicalSentAt: confirmedSentAt,
    duplicatePrevented: false,
    error: null,
  };
}

/**
 * Independent Official Presentation Allocation Confirmation Email Workflow.
 * - Requires persisted Active allocation and Presentation Allocation ID before PDF/email execution.
 * - Guards against concurrent duplicate clicks via in-flight promise map.
 * - Generates the dedicated Presentation Allocation Confirmation PDF and attaches it.
 * - Updates allocationEmailStatus / allocationEmailSentAt / allocationHistory email state.
 */
export async function sendOfficialPresentationAllocationEmail(params: {
  abstract: AbstractRecord;
  registration?: RegistrationRecord;
  isResend?: boolean;
}): Promise<AllocationEmailResult> {
  const { abstract, registration, isResend = false } = params;

  if (!isAbstractOfficiallyAllocated(abstract)) {
    return {
      success: false,
      status: 'FAILED',
      outcome: 'FAILED',
      newlySent: false,
      eventId: '',
      sentAt: null,
      error:
        'Cannot send allocation confirmation email because no Active official allocation is saved.',
    };
  }

  const allocationId = (abstract.presentationAllocationId || '').trim();
  const allocationInstanceId = resolveAllocationInstanceIdForRecord(abstract, allocationId);
  const dedupeKey = `${abstract.id}:${allocationId}:${allocationInstanceId || 'legacy'}:${
    isResend ? 'resend' : 'initial'
  }`;
  const existingFlight = inFlightClientDispatches.get(dedupeKey);
  if (existingFlight) {
    return existingFlight;
  }

  const runPromise = (async (): Promise<AllocationEmailResult> => {
    const baseAttempts =
      typeof abstract.allocationEmailAttempts === 'number' &&
      abstract.allocationEmailAttempts >= 1
        ? abstract.allocationEmailAttempts
        : 1;
    const attemptNumber = isResend ? baseAttempts + 1 : 1;
    const eventId = buildAllocationEmailEventId(allocationId, attemptNumber, allocationInstanceId);

    if (!isResend && abstract.allocationEmailStatus === 'Sent') {
      return {
        success: true,
        status: 'DUPLICATE_SUPPRESSED',
        outcome: 'DUPLICATE_SUPPRESSED',
        newlySent: false,
        eventId,
        sentAt: null,
        historicalSentAt: abstract.allocationEmailSentAt || null,
        duplicatePrevented: true,
      };
    }

    try {
      if (!auth.currentUser) {
        throw new Error('Organising Secretary authentication session is required.');
      }

      if (isResend) {
        await updateAllocationEmailTracking({
          abstractId: abstract.id,
          allocationId,
          status: 'Pending',
          error: null,
          incrementAttempt: true,
          currentAttempts: abstract.allocationEmailAttempts || 0,
          existingHistory: abstract.allocationHistory,
        });
      }

      const attachment = generatePresentationAllocationPDFBase64(abstract, registration);
      const idToken = await auth.currentUser.getIdToken();

      const response = await fetch('/api/email/allocation', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          eventId,
          abstractId: abstract.id,
          allocationId,
          ...(allocationInstanceId ? { allocationInstanceId } : {}),
          instanceType: 'allocation',
          isResend,
          attachment,
        }),
      });

      const rawText = await response.text().catch(() => '');
      let data: Record<string, unknown> = {};
      if (rawText) {
        try {
          const parsed = JSON.parse(rawText);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            data = parsed as Record<string, unknown>;
          }
        } catch {
          // Non-JSON upstream error
        }
      }

      const classified = classifyAllocationEmailApiResponse({
        responseOk: response.ok,
        httpStatus: response.status,
        eventId,
        data,
      });

      if (classified.outcome === 'FAILED') {
        await updateAllocationEmailTracking({
          abstractId: abstract.id,
          allocationId,
          status: 'Failed',
          error: classified.error || 'Failed to send Official Presentation Allocation Confirmation email.',
          existingHistory: abstract.allocationHistory,
        });
        return classified;
      }

      if (classified.outcome === 'DUPLICATE_SUPPRESSED') {
        await updateAllocationEmailTracking({
          abstractId: abstract.id,
          allocationId,
          status: 'Duplicate Suppressed',
          sentAt: null,
          error: classified.error || 'Duplicate suppressed by email service.',
          existingHistory: abstract.allocationHistory,
        });
        return classified;
      }

      await updateAllocationEmailTracking({
        abstractId: abstract.id,
        allocationId,
        status: 'Sent',
        sentAt: classified.sentAt,
        error: null,
        existingHistory: abstract.allocationHistory,
      });

      return classified;
    } catch (err) {
      const errMsg = sanitizeClientError(
        err,
        'Unexpected error sending Official Presentation Allocation Confirmation email.'
      );
      try {
        await updateAllocationEmailTracking({
          abstractId: abstract.id,
          allocationId,
          status: 'Failed',
          error: errMsg,
          existingHistory: abstract.allocationHistory,
        });
      } catch {
        // Preserve original error surface
      }
      return {
        success: false,
        status: 'FAILED',
        outcome: 'FAILED',
        newlySent: false,
        eventId,
        sentAt: null,
        error: errMsg,
      };
    }
  })().finally(() => {
    inFlightClientDispatches.delete(dedupeKey);
  });

  inFlightClientDispatches.set(dedupeKey, runPromise);
  return runPromise;
}
