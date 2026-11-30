import {
  buildAbstractAcceptedEventId,
  buildAbstractSubmittedEventId,
  buildRegistrationConfirmedEventId,
  buildRegistrationReceivedEventId,
  extractInstanceIdFromEventId,
  normalizeInstanceId,
  type AbstractIdentityInput,
  type RegistrationIdentityInput,
} from './eventIdentity';

export type AdminEmailStatus =
  | 'Pending'
  | 'Sent'
  | 'Already Sent'
  | 'Duplicate Suppressed'
  | 'Failed'
  | 'Not Sent';

export interface MinimalEmailLogLike {
  id?: string | null;
  eventId?: string | null;
  type?: string | null;
  referenceId?: string | null;
  registrationId?: string | null;
  regDocId?: string | null;
  abstractId?: string | null;
  status?: string | null;
  attemptCount?: number;
  createdAt?: string | null;
  lastAttemptedAt?: string | null;
  sentAt?: string | null;
  error?: string | null;
  hasAttachment?: boolean;
  duplicatePrevented?: boolean;
}

export interface MinimalRegistrationLike extends RegistrationIdentityInput {
  id: string;
  registrationId?: string | null;
  registrationInstanceId?: string | null;
  paymentStatus?: string | null;
  registrationStatus?: string | null;
  createdAt?: string | null;
}

export interface MinimalAbstractLike extends AbstractIdentityInput {
  id: string;
  abstractInstanceId?: string | null;
  status?: string | null;
  createdAt?: string | null;
  presentationAllocationId?: string | null;
  acceptancePdfStatus?: string | null;
  acceptanceEmailStatus?: string | null;
  acceptanceEmailSentAt?: string | null;
  acceptanceEmailError?: string | null;
  allocationEmailStatus?: string | null;
  allocationEmailSentAt?: string | null;
  allocationEmailError?: string | null;
}

/**
 * Verifies that an `emailLogs` document belongs to the exact persisted registration or
 * abstract record instance, preventing stale sequential-ID logs (e.g., pre-reset 23 Nov logs)
 * from surfacing as current dispatch state on a newer record (e.g., 27 Nov registration).
 */
export function isEmailLogMatchingRecord(
  log: MinimalEmailLogLike | null | undefined,
  record:
    | {
        id?: string | null;
        registrationId?: string | null;
        registrationInstanceId?: string | null;
        abstractInstanceId?: string | null;
        createdAt?: string | null;
      }
    | null
    | undefined
): boolean {
  if (!log || !record) return false;

  const logEventId = String(log.eventId || log.id || '').trim();
  const embeddedInst = extractInstanceIdFromEventId(logEventId);
  const recordRegInst = normalizeInstanceId(record.registrationInstanceId);
  const recordAbsInst = normalizeInstanceId(record.abstractInstanceId);
  const expectedInst = recordRegInst || recordAbsInst;

  if (expectedInst) {
    return embeddedInst === expectedInst;
  }

  // Record is legacy (no instance ID): reject logs carrying any foreign instance ID
  if (embeddedInst) {
    return false;
  }

  // Reject if log targets a different Firestore docId
  if (log.regDocId && record.id && log.regDocId.trim() !== record.id.trim()) {
    return false;
  }

  // Reject historical logs whose timestamp significantly predates record creation (> 60s skew tolerance)
  const recordCreatedMs = record.createdAt ? Date.parse(record.createdAt) : NaN;
  const logComparisonTs = log.sentAt || log.createdAt || log.lastAttemptedAt || '';
  const logMs = logComparisonTs ? Date.parse(logComparisonTs) : NaN;
  if (Number.isFinite(recordCreatedMs) && Number.isFinite(logMs) && logMs + 60_000 < recordCreatedMs) {
    return false;
  }

  return true;
}

export function normalizeAdminEmailLogStatus(
  log?: MinimalEmailLogLike | null
): AdminEmailStatus {
  if (!log) return 'Not Sent';
  const raw = String(log.status || '').trim();
  if (raw === 'Sent' || raw === 'Delivered') return 'Sent';
  if (raw === 'Already Sent') return 'Already Sent';
  if (raw === 'Duplicate Suppressed') return 'Duplicate Suppressed';
  if (raw === 'Pending') return 'Pending';
  if (raw === 'Failed' && log.duplicatePrevented === true) {
    return 'Duplicate Suppressed';
  }
  if (raw === 'Failed') return 'Failed';
  if (raw === 'Not Sent') return 'Not Sent';
  return 'Not Sent';
}

export function getSafeEmailLogForRecord<T extends MinimalEmailLogLike>(
  eventId: string,
  emailLogMap: ReadonlyMap<string, T>,
  record:
    | {
        id?: string | null;
        registrationId?: string | null;
        registrationInstanceId?: string | null;
        abstractInstanceId?: string | null;
        createdAt?: string | null;
      }
    | null
    | undefined
): T | undefined {
  if (!eventId || !record) return undefined;
  const direct = emailLogMap.get(eventId);
  if (direct && isEmailLogMatchingRecord(direct, record)) {
    return direct;
  }
  return undefined;
}

export interface RegistrationEmailViewState<T extends MinimalEmailLogLike = MinimalEmailLogLike> {
  doneEventId: string;
  confEventId: string;
  doneLog: T | undefined;
  confLog: T | undefined;
  doneStatus: AdminEmailStatus;
  confStatus: AdminEmailStatus;
  doneSentAt: string | null;
  confSentAt: string | null;
  doneError: string | null;
  confError: string | null;
  isVerified: boolean;
  canRetryDone: boolean;
  canRetryConf: boolean;
}

export function resolveRegistrationEmailView<T extends MinimalEmailLogLike>(
  reg: MinimalRegistrationLike,
  emailLogMap: ReadonlyMap<string, T>
): RegistrationEmailViewState<T> {
  const doneEventId = buildRegistrationReceivedEventId(reg);
  const confEventId = buildRegistrationConfirmedEventId(reg);
  const doneLog = getSafeEmailLogForRecord(doneEventId, emailLogMap, reg);
  const confLog = getSafeEmailLogForRecord(confEventId, emailLogMap, reg);
  const doneStatus = normalizeAdminEmailLogStatus(doneLog);
  const confStatus = normalizeAdminEmailLogStatus(confLog);
  const isVerified = reg.paymentStatus === 'Verified' && reg.registrationStatus === 'Approved';

  return {
    doneEventId,
    confEventId,
    doneLog,
    confLog,
    doneStatus,
    confStatus,
    doneSentAt:
      doneStatus === 'Sent' || doneStatus === 'Already Sent'
        ? doneLog?.sentAt || null
        : null,
    confSentAt:
      confStatus === 'Sent' || confStatus === 'Already Sent'
        ? confLog?.sentAt || null
        : null,
    doneError: doneStatus === 'Sent' ? null : doneLog?.error || null,
    confError: confStatus === 'Sent' ? null : confLog?.error || null,
    isVerified,
    canRetryDone:
      doneStatus !== 'Sent' &&
      doneStatus !== 'Already Sent' &&
      doneStatus !== 'Duplicate Suppressed',
    canRetryConf:
      isVerified &&
      confStatus !== 'Sent' &&
      confStatus !== 'Already Sent' &&
      confStatus !== 'Duplicate Suppressed',
  };
}

export interface ConsolidatedAcceptanceCommView {
  pdfStatus: 'Pending' | 'PDF Generated' | 'PDF Failed';
  emailStatus:
    | 'Pending'
    | 'Email Sent'
    | 'Already Sent'
    | 'Duplicate Suppressed'
    | 'Email Failed'
    | 'Not Sent';
  sentAt: string | null;
  retryAvailable: boolean;
  errorText: string | null;
}

export function resolveConsolidatedAcceptanceCommStatus(
  abs: MinimalAbstractLike,
  accLog?: MinimalEmailLogLike
): ConsolidatedAcceptanceCommView {
  const matchedLog = accLog && isEmailLogMatchingRecord(accLog, abs) ? accLog : undefined;
  const logStatus = normalizeAdminEmailLogStatus(matchedLog);

  const rawFieldStatus = (val: string | null | undefined): AdminEmailStatus | null => {
    if (!val) return null;
    if (
      val === 'Sent' ||
      val === 'Already Sent' ||
      val === 'Duplicate Suppressed' ||
      val === 'Failed' ||
      val === 'Pending' ||
      val === 'Not Sent'
    ) {
      return val;
    }
    return null;
  };

  const accFieldStatus = rawFieldStatus(abs.acceptanceEmailStatus);
  const allocFieldStatus = rawFieldStatus(abs.allocationEmailStatus);

  const effectiveEmailRaw: AdminEmailStatus =
    logStatus !== 'Not Sent'
      ? logStatus
      : accFieldStatus && accFieldStatus !== 'Not Sent'
      ? accFieldStatus
      : allocFieldStatus && allocFieldStatus !== 'Not Sent'
      ? allocFieldStatus
      : abs.status === 'Accepted'
      ? 'Pending'
      : 'Not Sent';

  const pdfStatus: 'Pending' | 'PDF Generated' | 'PDF Failed' =
    abs.acceptancePdfStatus === 'Failed'
      ? 'PDF Failed'
      : abs.acceptancePdfStatus === 'Generated'
      ? 'PDF Generated'
      : 'Pending';

  const emailStatus: ConsolidatedAcceptanceCommView['emailStatus'] =
    effectiveEmailRaw === 'Sent'
      ? 'Email Sent'
      : effectiveEmailRaw === 'Already Sent'
      ? 'Already Sent'
      : effectiveEmailRaw === 'Duplicate Suppressed'
      ? 'Duplicate Suppressed'
      : effectiveEmailRaw === 'Failed'
      ? 'Email Failed'
      : effectiveEmailRaw === 'Pending'
      ? 'Pending'
      : 'Not Sent';

  const sentAt =
    emailStatus === 'Email Sent'
      ? matchedLog?.sentAt || abs.acceptanceEmailSentAt || abs.allocationEmailSentAt || null
      : emailStatus === 'Already Sent'
      ? matchedLog
        ? matchedLog.sentAt || null
        : abs.acceptanceEmailSentAt || abs.allocationEmailSentAt || null
      : null;

  const retryAvailable =
    abs.status === 'Accepted' &&
    emailStatus !== 'Email Sent' &&
    emailStatus !== 'Already Sent' &&
    emailStatus !== 'Duplicate Suppressed' &&
    (emailStatus === 'Email Failed' ||
      emailStatus === 'Not Sent' ||
      pdfStatus === 'PDF Failed');

  const errorText =
    emailStatus === 'Email Sent'
      ? null
      : matchedLog?.error || abs.acceptanceEmailError || abs.allocationEmailError || null;

  return { pdfStatus, emailStatus, sentAt, retryAvailable, errorText };
}

export interface AbstractEmailViewState<T extends MinimalEmailLogLike = MinimalEmailLogLike> {
  subEventId: string;
  accEventId: string;
  subLog: T | undefined;
  accLog: T | undefined;
  subStatus: AdminEmailStatus;
  subSentAt: string | null;
  subError: string | null;
  canRetrySub: boolean;
  accComm: ConsolidatedAcceptanceCommView;
}

export function resolveAbstractEmailView<T extends MinimalEmailLogLike>(
  abs: MinimalAbstractLike,
  emailLogMap: ReadonlyMap<string, T>
): AbstractEmailViewState<T> {
  const subEventId = buildAbstractSubmittedEventId(abs);
  const accEventId = buildAbstractAcceptedEventId(abs);
  const subLog = getSafeEmailLogForRecord(subEventId, emailLogMap, abs);
  const accLog = getSafeEmailLogForRecord(accEventId, emailLogMap, abs);
  const subStatus = normalizeAdminEmailLogStatus(subLog);

  return {
    subEventId,
    accEventId,
    subLog,
    accLog,
    subStatus,
    subSentAt:
      subStatus === 'Sent' || subStatus === 'Already Sent'
        ? subLog?.sentAt || null
        : null,
    subError: subStatus === 'Sent' ? null : subLog?.error || null,
    canRetrySub:
      subStatus !== 'Sent' &&
      subStatus !== 'Already Sent' &&
      subStatus !== 'Duplicate Suppressed',
    accComm: resolveConsolidatedAcceptanceCommStatus(abs, accLog),
  };
}

export function resolveAllocationModalEmailState(abs: MinimalAbstractLike): {
  status: AdminEmailStatus;
  sentAt: string | null;
  error: string | null;
} {
  const raw = String(abs.allocationEmailStatus || '').trim();
  const status: AdminEmailStatus =
    raw === 'Sent'
      ? 'Sent'
      : raw === 'Already Sent'
      ? 'Already Sent'
      : raw === 'Duplicate Suppressed'
      ? 'Duplicate Suppressed'
      : raw === 'Failed'
      ? 'Failed'
      : raw === 'Not Sent'
      ? 'Not Sent'
      : 'Pending';

  return {
    status,
    sentAt:
      status === 'Sent' || status === 'Already Sent'
        ? abs.allocationEmailSentAt || null
        : null,
    error: status === 'Sent' ? null : abs.allocationEmailError || null,
  };
}

export function formatAllocationModalEmailDescription(state: {
  status: AdminEmailStatus;
  sentAt: string | null;
  error: string | null;
}): string {
  if (state.status === 'Sent') {
    return state.sentAt
      ? `Sent on ${new Date(state.sentAt).toLocaleString('en-IN')}`
      : 'Sent (dispatch timestamp unavailable)';
  }
  if (state.status === 'Already Sent') {
    return state.sentAt
      ? `Already Sent · Original dispatch: ${new Date(state.sentAt).toLocaleString('en-IN')} (no new email sent)`
      : 'Already Sent previously (no new email sent)';
  }
  if (state.status === 'Duplicate Suppressed') {
    return `Duplicate Suppressed (no new email sent)${
      state.error ? ` · ${state.error}` : ''
    }`;
  }
  if (state.error) {
    return `Last error: ${state.error}`;
  }
  if (state.status === 'Failed') {
    return 'Email dispatch failed';
  }
  if (state.status === 'Not Sent') {
    return 'Not sent';
  }
  return 'Pending dispatch';
}

export interface AcceptanceDispatchFeedbackState {
  allocationId: string;
  category: string;
  pdfStatus: 'Pending' | 'Generated' | 'Failed';
  emailStatus: 'Sent' | 'Already Sent' | 'Duplicate Suppressed' | 'Failed';
  emailError: string | null;
}

export function resolveAcceptanceDispatchFeedback(params: {
  allocationId: string;
  category: string;
  emailResult: {
    success: boolean;
    status?: string | null;
    outcome?: string | null;
    duplicatePrevented?: boolean;
    acceptancePdfStatus?: 'Pending' | 'Generated' | 'Failed' | null;
    error?: string | null;
  };
}): AcceptanceDispatchFeedbackState {
  const { allocationId, category, emailResult } = params;
  const pdfStatus: 'Pending' | 'Generated' | 'Failed' =
    emailResult.acceptancePdfStatus === 'Generated'
      ? 'Generated'
      : emailResult.acceptancePdfStatus === 'Failed'
      ? 'Failed'
      : 'Pending';

  if (emailResult.status === 'Already Sent') {
    return {
      allocationId,
      category,
      pdfStatus,
      emailStatus: 'Already Sent',
      emailError:
        emailResult.error || 'Email was already sent previously; no new email sent.',
    };
  }

  if (emailResult.outcome === 'DUPLICATE_SUPPRESSED' || emailResult.duplicatePrevented) {
    return {
      allocationId,
      category,
      pdfStatus,
      emailStatus: 'Duplicate Suppressed',
      emailError:
        emailResult.error ||
        'Duplicate suppressed by backend email engine; no new email sent.',
    };
  }

  if (emailResult.success) {
    return {
      allocationId,
      category,
      pdfStatus,
      emailStatus: 'Sent',
      emailError: null,
    };
  }

  const isPdfErr = (emailResult.error || '').toLowerCase().includes('pdf generation failed');
  return {
    allocationId,
    category,
    pdfStatus: isPdfErr ? 'Failed' : pdfStatus,
    emailStatus: 'Failed',
    emailError: emailResult.error || 'Email service unavailable.',
  };
}

