import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  collection,
  onSnapshot,
  doc,
  updateDoc,
  setDoc,
  getDocs,
} from 'firebase/firestore';
import {
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  User,
} from 'firebase/auth';
import { db, auth, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  Shield,
  CheckCircle2,
  XCircle,
  Clock,
  Search,
  Filter,
  Download,
  Eye,
  EyeOff,
  ArrowLeft,
  LogOut,
  X,
  AlertTriangle,
  Lock,
  LayoutDashboard,
  Users,
  FileText,
  FileCheck2,
  UserCheck,
  Settings,
  Trash2,
  FileSpreadsheet,
  Link as LinkIcon,
  Check,
  ExternalLink,
  RefreshCw,
  Mail,
  Award,
  Sparkles,
  Layers,
  ChevronRight,
  ChevronDown,
  Printer,
  Mic,
  Presentation,
  Monitor,
  RotateCcw,
  Database,
  Utensils,
  Columns,
  Trophy,
  Info,
  Hourglass,
} from 'lucide-react';
import {
  TableBulkActionBar,
  TablePaginationBar,
  BulkActionConfirmModal,
  type BulkConfirmModalConfig,
  type PageSizeOption,
} from './DashboardTableControls';
import { AdminBackupManager } from './AdminBackupManager';
import {
  DuplicateComparisonModal,
  type ComparisonModalTarget,
} from './DuplicateComparisonModal';
import { EditRegistrationIdentifiersPanel } from './EditRegistrationIdentifiersPanel';
import {
  AUTHORIZED_ADMIN_EMAILS,
  isAuthorizedAdminUser,
} from '../lib/backupService';
import {
  MIN_ADMIN_PASSWORD_LENGTH,
  ORG_SECRETARY_EMAIL,
  changeAuthenticatedAdminPassword,
  mapFirebaseAuthError,
  requestOrgSecretaryPasswordReset,
  resolveOrgSecretaryEmail,
} from '../lib/adminAuthService';
import {
  RegistrationRecord,
  AbstractRecord,
  DuplicateUtrExceptionPayload,
  verifyPaymentAndAllocateRegId,
  deleteAbstractRecord,
  deleteRegistrationRecord,
  exportRegistrationsToExcel,
  exportAbstractsToExcel,
  exportMasterParticipantsToExcel,
  generateRegistrationSubmissionReceiptPDF,
  generateRegistrationReceiptPDF,
  generateSubmissionReceiptPDF,
  generateAcceptanceLetterPDF,
  createRegistrationSubmissionReceiptPreviewUrl,
  createRegistrationConfirmationPreviewUrl,
  createAbstractSubmissionAckPreviewUrl,
  createAbstractAcceptanceLetterPreviewUrl,
} from '../lib/managementService';
import {
  formatParticipantDisplayName,
  formatAcademicProfileSummary,
  getParticipantStructuredDetailRows,
} from '../lib/participantFields';
import {
  analyzeDuplicateTransactionReferences,
  getConflictingRegistrationsForRecord,
} from '../lib/utrValidationService';
import {
  runFullDuplicateAudit,
  syncMissingUniquenessReservations,
} from '../lib/duplicatePreventionService';
import {
  exportAllAbstractsToWord,
  ABSTRACT_WORD_FILENAME,
} from '../lib/abstractWordExport';
import {
  AbstractTypeFilterValue,
  CANONICAL_CONFERENCE_TRACKS,
  FoodPreferenceFilterValue,
  InstitutionCategoryValue,
  InstitutionFilterValue,
  ParticipationModeFilterValue,
  PharmaQuestFilterValue,
  PresentationDashboardFilter,
  classifyAbstractPresentationType,
  classifyParticipationMode,
  computeAbstractOverviewSummary,
  computeFoodPreferenceStats,
  computePharmaQuestStats,
  computePresentationDashboardMetrics,
  computeRegistrationInstitutionStats,
  formatFoodPreferenceDisplay,
  formatInstitutionCategoryLabel,
  formatRegistrationPresentationPlan,
  getLinkedRegistrationForAbstractRecord,
  isAbstractBulkEligible,
  isPharmaQuestRegistration,
  isRegistrationBulkEligible,
  matchesFoodPreferenceFilter,
  normalizeInstitutionCategory,
  normalizeRegKey,
  resolveCanonicalTrackId,
} from '../lib/presentationDashboardStats';
import { SCIENTIFIC_TRACKS } from '../data/conferenceData';
import {
  EMAIL_EVENT_LABELS,
  type EmailEventType,
  type EmailLogRecord,
  cleanupOrphanedFailedEmailLogs,
  findOrphanedFailedEmailLogs,
  getAbstractAcceptedEventId,
  retryEmailNotification,
  triggerAbstractAcceptedEmail,
  triggerRegistrationConfirmedEmail,
} from '../lib/emailService';
import {
  normalizeAdminEmailLogStatus,
  resolveAbstractEmailView,
  formatAllocationModalEmailDescription,
  resolveAllocationModalEmailState,
  resolveConsolidatedAcceptanceCommStatus,
  resolveRegistrationEmailView,
} from '../lib/emailStatusUi';
import { extractInstanceIdFromEventId } from '../lib/eventIdentity';
import {
  OFFICIAL_ALLOCATION_CATEGORIES,
  approveAndAllocateAbstract,
  confirmOfficialPresentationAllocation,
  getAllocationFilterCategoryKey,
  getOfficialAllocationCategory,
  isAbstractOfficiallyAllocated,
  isValidOfficialAllocationCategory,
} from '../lib/presentationAllocationService';
import {
  createPresentationAllocationPreviewUrl,
  generatePresentationAllocationPDF,
} from '../lib/allocationPdf';
import { sendOfficialPresentationAllocationEmail } from '../lib/allocationEmailService';
import type { OfficialAllocationCategory } from '../lib/managementService';

// Authorized administrator emails
const ADMIN_EMAILS = AUTHORIZED_ADMIN_EMAILS;

export const AdminPortal: React.FC<{ onExit: () => void }> = ({ onExit }) => {
  // Navigation tabs in Org. Secretary Dashboard
  type DashboardTab =
    | 'overview'
    | 'registrations'
    | 'abstracts'
    | 'search'
    | 'reports'
    | 'backup'
    | 'settings';

  const [activeTab, setActiveTab] = useState<DashboardTab>('overview');
  const [user, setUser] = useState<User | null>(null);
  const [isAdminAuth, setIsAdminAuth] = useState(false);
  const [authLoading, setAuthLoading] = useState(true);

  // Login form state (no default credentials prefilled or exposed in UI)
  const [usernameOrEmail, setUsernameOrEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  // Forgot Password inline flow state
  const [showForgotPassword, setShowForgotPassword] = useState(false);
  const [resetEmailInput, setResetEmailInput] = useState(ORG_SECRETARY_EMAIL);
  const [isSendingReset, setIsSendingReset] = useState(false);
  const [resetFeedback, setResetFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Live collections from Firestore
  const [registrations, setRegistrations] = useState<RegistrationRecord[]>([]);
  const [abstracts, setAbstracts] = useState<AbstractRecord[]>([]);
  const [emailLogs, setEmailLogs] = useState<EmailLogRecord[]>([]);
  const [regsSnapshotReady, setRegsSnapshotReady] = useState(false);
  const [absSnapshotReady, setAbsSnapshotReady] = useState(false);
  const [emailLogsSnapshotReady, setEmailLogsSnapshotReady] = useState(false);
  const cleanedOrphanedLogIdsRef = useRef<Set<string>>(new Set());
  const [retryingEmailEventId, setRetryingEmailEventId] = useState<string | null>(null);
  const [loadingData, setLoadingData] = useState(true);

  // Global Record Type Filter ('all' | 'live' | 'test') — defaults to showing all records directly
  const [recordTypeFilter] = useState<'all' | 'live' | 'test'>('all');

  // Registration Filter & Search states (all default to 'all' / empty so complete database shows on load)
  const [regSearchQuery, setRegSearchQuery] = useState('');
  const [regStatusFilter, setRegStatusFilter] = useState<string>('all');
  const [regCategoryFilter, setRegCategoryFilter] = useState<string>('all');
  const [regInstitutionFilter, setRegInstitutionFilter] = useState<InstitutionFilterValue>('all');
  const [regParticipationModeFilter, setRegParticipationModeFilter] =
    useState<ParticipationModeFilterValue>('all');
  const [regFoodPreferenceFilter, setRegFoodPreferenceFilter] =
    useState<FoodPreferenceFilterValue>('all');
  const [regPharmaQuestFilter, setRegPharmaQuestFilter] =
    useState<PharmaQuestFilterValue>('all');
  const [updatingInstCatId, setUpdatingInstCatId] = useState<string | null>(null);

  // Registration Bulk Selection, Expandable Row & Pagination states
  const [selectedRegIds, setSelectedRegIds] = useState<Set<string>>(() => new Set());
  const [regPage, setRegPage] = useState<number>(1);
  const [regPageSize, setRegPageSize] = useState<PageSizeOption>(50);
  const [expandedRegId, setExpandedRegId] = useState<string | null>(null);

  // Abstract Filter & Search states (default to 'all' / empty)
  const [absSearchQuery, setAbsSearchQuery] = useState('');
  const [absStatusFilter, setAbsStatusFilter] = useState<string>('all');
  const [absTrackFilter, setAbsTrackFilter] = useState<string>('all');
  const [absTypeFilter, setAbsTypeFilter] = useState<AbstractTypeFilterValue>('all');
  const [absPharmaQuestFilter, setAbsPharmaQuestFilter] =
    useState<PharmaQuestFilterValue>('all');
  const [absInstitutionFilter, setAbsInstitutionFilter] = useState<InstitutionFilterValue>('all');
  const [presentationDashboardFilter, setPresentationDashboardFilter] =
    useState<PresentationDashboardFilter>('all');
  const [showPendingBreakdown, setShowPendingBreakdown] = useState(false);
  const [showPresentationAnalytics, setShowPresentationAnalytics] = useState(false);

  // Abstract Bulk Selection & Pagination states
  const [selectedAbsIds, setSelectedAbsIds] = useState<Set<string>>(() => new Set());
  const [absPage, setAbsPage] = useState<number>(1);
  const [absPageSize, setAbsPageSize] = useState<PageSizeOption>(50);

  // Shared Bulk Approval / Rejection Confirmation Modal state
  const [bulkConfirmConfig, setBulkConfirmConfig] = useState<BulkConfirmModalConfig | null>(null);
  const [bulkActionRemarks, setBulkActionRemarks] = useState('');
  const [bulkProcessing, setBulkProcessing] = useState(false);
  const [bulkProgressText, setBulkProgressText] = useState<string | null>(null);

  // Unified Participant Search state
  const [unifiedSearchQuery, setUnifiedSearchQuery] = useState('');

  // Modals & Scrutiny
  const [selectedReg, setSelectedReg] = useState<RegistrationRecord | null>(null);
  const [selectedAbs, setSelectedAbs] = useState<AbstractRecord | null>(null);
  const [previewProofReg, setPreviewProofReg] = useState<RegistrationRecord | null>(null);
  const [actionRemarks, setActionRemarks] = useState('');
  const [processingAction, setProcessingAction] = useState(false);
  const [actionSuccessMsg, setActionSuccessMsg] = useState<string | null>(null);
  const [exportingWord, setExportingWord] = useState(false);
  const [wordExportFeedback, setWordExportFeedback] = useState<{
    type: 'success' | 'warning' | 'error';
    title: string;
    message: string;
    flaggedIds?: string[];
  } | null>(null);

  // Unified Abstract Review, Approval & Presentation Category Allocation state
  const [reviewCategoryChoice, setReviewCategoryChoice] = useState<string>('');
  const [approveConfirmStep, setApproveConfirmStep] = useState<boolean>(false);
  const [reviewModalError, setReviewModalError] = useState<string | null>(null);
  const [reviewModalSuccess, setReviewModalSuccess] = useState<{
    allocationId: string;
    category: OfficialAllocationCategory;
    pdfStatus?: 'Pending' | 'Generated' | 'Failed';
    emailStatus?: 'Sent' | 'Already Sent' | 'Duplicate Suppressed' | 'Failed' | 'Pending';
    emailError?: string | null;
  } | null>(null);
  const inFlightAbstractApprovalIdsRef = useRef<Set<string>>(new Set());

  // Official Presentation Allocation ID Filter & Dedicated Modal state
  type AbsOfficialAllocationFilterValue =
    | 'all'
    | 'allocated'
    | 'not_allocated'
    | 'oral'
    | 'poster'
    | 'eposter';
  const [absAllocationFilter, setAbsAllocationFilter] =
    useState<AbsOfficialAllocationFilterValue>('all');
  const [allocationModalAbs, setAllocationModalAbs] = useState<AbstractRecord | null>(null);
  const [allocationCategoryChoice, setAllocationCategoryChoice] = useState<string>('');
  const [allocationChangeReason, setAllocationChangeReason] = useState<string>('');
  const [allocationConfirmChangeStep, setAllocationConfirmChangeStep] = useState<boolean>(false);
  const [allocationConfirming, setAllocationConfirming] = useState<boolean>(false);
  const [allocationEmailSending, setAllocationEmailSending] = useState<boolean>(false);
  const [allocationModalFeedback, setAllocationModalFeedback] = useState<{
    type: 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);

  // Delete Confirmation Modals
  const [regToDelete, setRegToDelete] = useState<RegistrationRecord | null>(null);
  const [absToDelete, setAbsToDelete] = useState<AbstractRecord | null>(null);
  const [deleteBothLinked, setDeleteBothLinked] = useState(true);

  // Comprehensive Duplicate & Data Integrity Audit Filter, Comparison Modal & Exception State
  type RegDuplicateFilterValue =
    | 'all'
    | 'any_flagged'
    | 'duplicate_utr'
    | 'duplicate_contact'
    | 'similar_name';
  const [regDuplicateFilter, setRegDuplicateFilter] = useState<RegDuplicateFilterValue>('all');
  const [showFlaggedAbstractsOnly, setShowFlaggedAbstractsOnly] = useState(false);
  const [comparisonTarget, setComparisonTarget] = useState<ComparisonModalTarget | null>(null);
  const [duplicateExceptionTarget, setDuplicateExceptionTarget] = useState<{
    reg: RegistrationRecord;
    conflicts: RegistrationRecord[];
  } | null>(null);
  const [duplicateExceptionConfirmed, setDuplicateExceptionConfirmed] = useState(false);
  const [duplicateExceptionReason, setDuplicateExceptionReason] = useState('');
  const syncedUniquenessSignatureRef = useRef<string>('');

  // Settings / Password update (with current password reauthentication)
  const [currentPasswordInput, setCurrentPasswordInput] = useState('');
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [passwordChangeMsg, setPasswordChangeMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isChangingPassword, setIsChangingPassword] = useState(false);

  // In-app PDF Document Preview modal state (with Blob URL cleanup)
  const [pdfPreview, setPdfPreview] = useState<{
    title: string;
    subtitle: string;
    filename: string;
    url: string;
    onDownload: () => void;
  } | null>(null);

  const openPdfPreview = (config: {
    title: string;
    subtitle: string;
    build: () => { url: string; filename: string };
    onDownload: () => void;
  }) => {
    try {
      const { url, filename } = config.build();
      setPdfPreview((prev) => {
        if (prev?.url) {
          URL.revokeObjectURL(prev.url);
        }
        return {
          title: config.title,
          subtitle: config.subtitle,
          filename,
          url,
          onDownload: config.onDownload,
        };
      });
    } catch (err: any) {
      alert(err?.message || 'Unable to generate PDF preview.');
    }
  };

  const closePdfPreview = () => {
    setPdfPreview((prev) => {
      if (prev?.url) {
        URL.revokeObjectURL(prev.url);
      }
      return null;
    });
  };

  useEffect(() => {
    return () => {
      if (pdfPreview?.url) {
        URL.revokeObjectURL(pdfPreview.url);
      }
    };
  }, [pdfPreview?.url]);

  // Check auth state and verify admin authorization
  useEffect(() => {
    let active = true;
    const unsub = onAuthStateChanged(auth, async (currentUser) => {
      if (!active) return;
      if (!currentUser) {
        setUser(null);
        setIsAdminAuth(false);
        setAuthLoading(false);
        return;
      }

      const authorized = await isAuthorizedAdminUser(currentUser);
      if (!active) return;

      if (authorized) {
        setUser(currentUser);
        setIsAdminAuth(true);
      } else {
        setUser(null);
        setIsAdminAuth(false);
        setLoginError(
          `Access denied for ${currentUser.email || 'this account'}. Only authorised Organising Secretary accounts can access this portal.`
        );
        try {
          await signOut(auth);
        } catch {
          // Ignore sign-out cleanup failure
        }
      }
      setAuthLoading(false);
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  // Block direct navigation or manual URL routes targeting removed Accommodation Management
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const enforceAllowedDashboardRoute = () => {
      const path = window.location.pathname.toLowerCase().replace(/\/+$/, '') || '/';
      const hash = window.location.hash.toLowerCase();
      const searchParams = new URLSearchParams(window.location.search);
      const tabParam = (searchParams.get('tab') || '').trim().toLowerCase();

      const targetsRemovedAccommodationRoute =
        path === '/admin/hospitality' ||
        path === '/admin/accommodation' ||
        path === '/admin/accommodations' ||
        hash === '#admin/hospitality' ||
        hash === '#admin/accommodation' ||
        hash === '#admin/accommodations' ||
        tabParam === 'hospitality' ||
        tabParam === 'accommodation' ||
        tabParam === 'accommodations';

      if (targetsRemovedAccommodationRoute) {
        setActiveTab('overview');
        try {
          window.history.replaceState(null, '', '/admin');
        } catch {
          // Ignore history errors in restricted environments
        }
      }
    };

    enforceAllowedDashboardRoute();
    window.addEventListener('hashchange', enforceAllowedDashboardRoute);
    window.addEventListener('popstate', enforceAllowedDashboardRoute);
    return () => {
      window.removeEventListener('hashchange', enforceAllowedDashboardRoute);
      window.removeEventListener('popstate', enforceAllowedDashboardRoute);
    };
  }, []);

  // Real-time Firestore streaming when authenticated
  useEffect(() => {
    if (!isAdminAuth) {
      setRegsSnapshotReady(false);
      setAbsSnapshotReady(false);
      setEmailLogsSnapshotReady(false);
      cleanedOrphanedLogIdsRef.current.clear();
      syncedUniquenessSignatureRef.current = '';
      return;
    }

    setLoadingData(true);
    setRegsSnapshotReady(false);
    setAbsSnapshotReady(false);
    setEmailLogsSnapshotReady(false);

    // 1. Stream Registrations
    const regUnsub = onSnapshot(
      collection(db, 'registrations'),
      (snapshot) => {
        const list = snapshot.docs.map((d) => ({
          ...d.data(),
          id: d.id,
        })) as RegistrationRecord[];
        // Sort newest first
        list.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
        setRegistrations(list);
        setRegsSnapshotReady(true);
        setLoadingData(false);
      },
      (error) => {
        console.error('Error streaming registrations:', error);
        handleFirestoreError(error, OperationType.GET, 'registrations');
        setLoadingData(false);
      }
    );

    // 2. Stream Abstracts
    const absUnsub = onSnapshot(
      collection(db, 'abstractSubmissions'),
      (snapshot) => {
        const list = snapshot.docs.map((d) => ({
          ...d.data(),
          id: d.id,
        })) as AbstractRecord[];
        list.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
        setAbstracts(list);
        setAbsSnapshotReady(true);
      },
      (error) => {
        console.error('Error streaming abstracts:', error);
        handleFirestoreError(error, OperationType.GET, 'abstractSubmissions');
      }
    );

    // 3. Stream Automated Email Notification Logs
    const emailUnsub = onSnapshot(
      collection(db, 'emailLogs'),
      (snapshot) => {
        const list = snapshot.docs.map((d) => ({
          ...d.data(),
          id: d.id,
        })) as EmailLogRecord[];
        list.sort(
          (a, b) =>
            new Date(b.lastAttemptedAt || b.createdAt || b.timestamp || 0).getTime() -
            new Date(a.lastAttemptedAt || a.createdAt || a.timestamp || 0).getTime()
        );
        setEmailLogs(list);
        setEmailLogsSnapshotReady(true);
      },
      (error) => {
        console.error('Error streaming email logs:', error);
        handleFirestoreError(error, OperationType.GET, 'emailLogs');
      }
    );

    return () => {
      regUnsub();
      absUnsub();
      emailUnsub();
    };
  }, [isAdminAuth]);

  // Automatically remove obsolete orphaned failed email logs from Firestore once
  // all three collections have hydrated (preserves Sent logs and any logs for existing records)
  useEffect(() => {
    if (!isAdminAuth || !regsSnapshotReady || !absSnapshotReady || !emailLogsSnapshotReady) {
      return;
    }

    const orphaned = findOrphanedFailedEmailLogs({
      emailLogs,
      registrations,
      abstracts,
    }).filter((log) => !cleanedOrphanedLogIdsRef.current.has((log.id || log.eventId || '').trim()));

    if (orphaned.length === 0) return;

    for (const log of orphaned) {
      const id = (log.id || log.eventId || '').trim();
      if (id) cleanedOrphanedLogIdsRef.current.add(id);
    }

    void cleanupOrphanedFailedEmailLogs({
      emailLogs: orphaned,
      registrations,
      abstracts,
    });
  }, [isAdminAuth, regsSnapshotReady, absSnapshotReady, emailLogsSnapshotReady, emailLogs, registrations, abstracts]);

  // Idempotent, non-destructive backfill of missing /paymentTransactions and /uniquenessReservations
  // so legacy registrations & abstracts are covered by real-time duplicate checks without altering records
  useEffect(() => {
    if (!isAdminAuth || !regsSnapshotReady || !absSnapshotReady) {
      return;
    }
    if (registrations.length === 0 && abstracts.length === 0) {
      return;
    }

    const syncSig = `${registrations.map((r) => `${r.id}:${r.updatedAt || ''}`).join('|')}##${abstracts
      .map((a) => `${a.id}:${a.updatedAt || ''}`)
      .join('|')}`;
    if (syncSig === syncedUniquenessSignatureRef.current) {
      return;
    }
    syncedUniquenessSignatureRef.current = syncSig;

    void syncMissingUniquenessReservations(registrations, abstracts);
  }, [isAdminAuth, regsSnapshotReady, absSnapshotReady, registrations, abstracts]);

  // Handle Org. Secretary Login (username/email + password only)
  const handleOrgSecretaryLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);

    const effectiveEmail = resolveOrgSecretaryEmail(usernameOrEmail);
    if (!effectiveEmail) {
      setLoginError('Please enter your username or email address.');
      return;
    }
    if (!password) {
      setLoginError('Please enter your password.');
      return;
    }

    setIsLoggingIn(true);
    try {
      const cred = await signInWithEmailAndPassword(auth, effectiveEmail, password);
      const authorized = await isAuthorizedAdminUser(cred.user);
      if (!authorized) {
        await signOut(auth);
        setLoginError(
          `Access denied for ${cred.user.email || effectiveEmail}. Only authorised Organising Secretary accounts may sign in.`
        );
        return;
      }
      setPassword('');
      setShowForgotPassword(false);
      setResetFeedback(null);
      setIsAdminAuth(true);
    } catch (err: any) {
      console.error('Login error:', err);
      setLoginError(mapFirebaseAuthError(err, 'login'));
    } finally {
      setIsLoggingIn(false);
    }
  };

  // Handle Forgot Password (sends secure, time-limited Firebase Auth reset email)
  const handleForgotPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetFeedback(null);
    setIsSendingReset(true);

    try {
      const result = await requestOrgSecretaryPasswordReset(auth, resetEmailInput);
      if (result.ok) {
        setResetFeedback({
          type: 'success',
          text: `A secure, time-limited password reset link has been sent to ${result.email}. Please check your inbox (and spam folder) to complete the reset.`,
        });
      } else {
        setResetFeedback({
          type: 'error',
          text: result.error,
        });
      }
    } finally {
      setIsSendingReset(false);
    }
  };

  const handleLogout = async () => {
    try {
      await signOut(auth);
    } catch (e) {
      console.warn('Sign out error:', e);
    }
    setUser(null);
    setIsAdminAuth(false);
  };

  // Full-database Duplicate UTR & Comprehensive Data Integrity Audit
  // (scans ALL registrations and ALL abstracts across every status regardless of active UI filters)
  const duplicateUtrAnalysis = useMemo(
    () => analyzeDuplicateTransactionReferences(registrations),
    [registrations]
  );

  const fullDuplicateAudit = useMemo(
    () => runFullDuplicateAudit(registrations, abstracts),
    [registrations, abstracts]
  );

  // Payment Verification Handler: Generates AICONDDxxx atomically & dispatches Event 2 email
  // Hard-blocks duplicate Registration IDs (no exception permitted); blocks duplicate UTRs unless authorised exception is logged
  const handleVerifyPayment = async (
    reg: RegistrationRecord,
    duplicateException?: DuplicateUtrExceptionPayload
  ) => {
    const regFlags = fullDuplicateAudit.registrationFlagsByDocId.get(reg.id) || [];
    const dupRegIdGroup = regFlags.find((g) => g.type === 'duplicate_reg_id');
    if (dupRegIdGroup) {
      setActionSuccessMsg(
        `Verification blocked: Registration ID "${reg.registrationId || reg.id}" is duplicated across multiple records. Exceptions are never permitted for duplicate Registration IDs.`
      );
      setComparisonTarget({ kind: 'registration', group: dupRegIdGroup });
      return;
    }

    const conflicts = getConflictingRegistrationsForRecord(
      reg,
      registrations,
      duplicateUtrAnalysis
    );

    if (conflicts.length > 0 && !duplicateException?.approved) {
      setDuplicateExceptionTarget({ reg, conflicts });
      setDuplicateExceptionConfirmed(false);
      setDuplicateExceptionReason('');
      return;
    }

    setProcessingAction(true);
    setActionSuccessMsg(null);
    try {
      const adminIdentity = user?.email || 'org.secy.cp@srmist.edu.in';
      const remarksText = actionRemarks.trim() || 'Payment verified by Org. Secretary.';
      const allocatedId = await verifyPaymentAndAllocateRegId(
        reg.id,
        adminIdentity,
        remarksText,
        duplicateException
      );

      const nowIso = new Date().toISOString();
      const verifiedRegSnapshot: RegistrationRecord = {
        ...reg,
        registrationId: allocatedId,
        paymentStatus: 'Verified',
        registrationStatus: 'Approved',
        adminRemarks: duplicateException?.approved
          ? `[DUPLICATE UTR EXCEPTION AUTHORISED: ${duplicateException.reason.trim()}] ${remarksText}`.slice(
              0,
              500
            )
          : remarksText,
        ...(duplicateException?.approved
          ? {
              duplicateUtrExceptionApproved: true,
              duplicateUtrExceptionReason: duplicateException.reason.trim(),
              duplicateUtrExceptionApprovedBy: adminIdentity,
              duplicateUtrExceptionApprovedAt: nowIso,
            }
          : {}),
        verifiedBy: adminIdentity,
        verifiedAt: nowIso,
        updatedAt: nowIso,
      };

      // Non-blocking email dispatch: payment verification remains committed even if email fails
      let emailNote = '';
      try {
        const emailResult = await triggerRegistrationConfirmedEmail(verifiedRegSnapshot);
        if (emailResult.outcome === 'DUPLICATE_SUPPRESSED' || emailResult.duplicatePrevented) {
          emailNote =
            ' Confirmation email duplicate-suppressed in backend (no new email dispatched).';
        } else if (emailResult.success) {
          emailNote = ' Confirmation email with Receipt PDF sent.';
        } else {
          emailNote = ` Confirmation email failed (${emailResult.error || 'upstream error'}) — use Retry in dashboard.`;
        }
      } catch (emailErr: any) {
        console.warn('Non-fatal Event 2 email dispatch error:', emailErr);
        emailNote = ' Confirmation email could not be sent — use Retry in dashboard.';
      }

      setActionSuccessMsg(
        duplicateException?.approved
          ? `Authorised duplicate UTR exception logged & payment verified for ${formatParticipantDisplayName(reg)} (Registration ID: ${allocatedId}).${emailNote}`
          : `Payment verified for ${formatParticipantDisplayName(reg)} (Registration ID: ${allocatedId}).${emailNote}`
      );
      setSelectedReg(null);
      setDuplicateExceptionTarget(null);
      setDuplicateExceptionConfirmed(false);
      setDuplicateExceptionReason('');
      setActionRemarks('');
    } catch (err: any) {
      console.error('Failed to verify payment:', err);
      setActionSuccessMsg(`Payment verification failed: ${err.message || 'Firestore error'}`);
    } finally {
      setProcessingAction(false);
    }
  };

  // Payment Rejection Handler
  const handleRejectPayment = async (reg: RegistrationRecord) => {
    setProcessingAction(true);
    try {
      const adminIdentity = user?.email || 'org.secy.cp@srmist.edu.in';
      const timestamp = new Date().toISOString();
      await updateDoc(doc(db, 'registrations', reg.id), {
        paymentStatus: 'Rejected',
        registrationStatus: 'Rejected',
        adminRemarks: actionRemarks.trim() || 'Payment transaction reference unverified.',
        verifiedBy: adminIdentity,
        verifiedAt: timestamp,
        updatedAt: timestamp,
      });

      setSelectedReg(null);
      setActionRemarks('');
      setActionSuccessMsg(`Payment rejected for ${formatParticipantDisplayName(reg)}. Marked as requiring correction.`);
    } catch (err: any) {
      console.error('Failed to reject payment:', err);
      alert('Error updating payment status in Firestore.');
    } finally {
      setProcessingAction(false);
    }
  };

  // Payment Proof Helpers
  const isProofValid = (reg: RegistrationRecord | null): boolean => {
    if (!reg) return false;
    const data = reg.paymentProofData || reg.paymentProofUrl;
    if (!data || typeof data !== 'string') return false;
    if (data.includes('...[secured]')) return false;
    if (data.length < 200 && !data.startsWith('http')) return false;
    return true;
  };

  const handleDownloadProof = (reg: RegistrationRecord) => {
    const data = reg.paymentProofData || reg.paymentProofUrl;
    if (!data) return;
    const isPdf = data.startsWith('data:application/pdf') || (reg.paymentProofName && reg.paymentProofName.toLowerCase().endsWith('.pdf'));
    const ext = isPdf ? 'pdf' : 'png';
    const filename = reg.paymentProofName || `payment-proof-${reg.registrationId || reg.id}.${ext}`;
    const link = document.createElement('a');
    link.href = data;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleOpenProofNewTab = (reg: RegistrationRecord) => {
    const data = reg.paymentProofData || reg.paymentProofUrl;
    if (!data) return;
    if (data.startsWith('data:')) {
      try {
        const parts = data.split(',');
        const mimeMatch = parts[0].match(/:(.*?);/);
        const mime = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
        const bstr = atob(parts[1]);
        let n = bstr.length;
        const u8arr = new Uint8Array(n);
        while (n--) {
          u8arr[n] = bstr.charCodeAt(n);
        }
        const blob = new Blob([u8arr], { type: mime });
        const blobUrl = URL.createObjectURL(blob);
        window.open(blobUrl, '_blank');
      } catch {
        window.open(data, '_blank');
      }
    } else {
      window.open(data, '_blank');
    }
  };

  // Live view of the currently open Abstract Review Modal record (syncs immediately with Firestore snapshot)
  const liveSelectedAbs = useMemo(() => {
    if (!selectedAbs) return null;
    return abstracts.find((a) => a.id === selectedAbs.id) || selectedAbs;
  }, [selectedAbs, abstracts]);

  const openAbstractReviewModal = (abs: AbstractRecord) => {
    setSelectedAbs(abs);
    setActionRemarks(abs.reviewNotes || '');
    setReviewCategoryChoice('');
    setApproveConfirmStep(false);
    setReviewModalError(null);
    setReviewModalSuccess(null);
  };

  const closeAbstractReviewModal = () => {
    if (processingAction) return;
    setSelectedAbs(null);
    setActionRemarks('');
    setReviewCategoryChoice('');
    setApproveConfirmStep(false);
    setReviewModalError(null);
    setReviewModalSuccess(null);
  };

  // Dedicated Official Presentation Allocation Modal (Strictly for Authorised Admin Category Correction on already-Approved abstracts)
  const liveAllocationModalAbs = useMemo(() => {
    if (!allocationModalAbs) return null;
    return abstracts.find((a) => a.id === allocationModalAbs.id) || allocationModalAbs;
  }, [allocationModalAbs, abstracts]);

  const openOfficialAllocationModal = (abs: AbstractRecord, startInChangeStep = false) => {
    if (abs.status !== 'Accepted') {
      openAbstractReviewModal(abs);
      setReviewModalError(
        'Please select a Presentation Category and use "Approve & Allocate" to approve and allocate this abstract in one step.'
      );
      return;
    }
    setAllocationModalAbs(abs);
    setAllocationCategoryChoice('');
    setAllocationChangeReason('');
    setAllocationConfirmChangeStep(startInChangeStep && isAbstractOfficiallyAllocated(abs));
    setAllocationModalFeedback(null);
  };

  const closeOfficialAllocationModal = () => {
    if (allocationConfirming || allocationEmailSending) return;
    setAllocationModalAbs(null);
    setAllocationCategoryChoice('');
    setAllocationChangeReason('');
    setAllocationConfirmChangeStep(false);
    setAllocationModalFeedback(null);
  };

  const handleConfirmOfficialAllocation = async () => {
    const targetAbs = liveAllocationModalAbs;
    if (!targetAbs || allocationConfirming || allocationEmailSending) return;
    if (targetAbs.status === 'Rejected') {
      setAllocationModalFeedback({
        type: 'error',
        text: 'Rejected abstracts cannot be allotted an official presentation slot.',
      });
      return;
    }
    if (targetAbs.status !== 'Accepted') {
      setAllocationModalFeedback({
        type: 'error',
        text: 'Abstract must be approved via "Approve & Allocate" before category correction.',
      });
      return;
    }
    if (!isValidOfficialAllocationCategory(allocationCategoryChoice)) {
      setAllocationModalFeedback({
        type: 'error',
        text: 'Please select an Official Presentation Category before confirming allocation.',
      });
      return;
    }

    setAllocationConfirming(true);
    setAllocationModalFeedback(null);
    setActionSuccessMsg(null);

    try {
      const adminIdentity = user?.email || 'org.secy.cp@srmist.edu.in';
      const result = await confirmOfficialPresentationAllocation({
        abstractId: targetAbs.id,
        category: allocationCategoryChoice as OfficialAllocationCategory,
        adminEmail: adminIdentity,
        changeReason: allocationChangeReason,
      });

      setAllocationModalAbs(result.updatedAbstract);
      if (selectedAbs?.id === result.updatedAbstract.id) {
        setSelectedAbs(result.updatedAbstract);
      }
      setAllocationConfirmChangeStep(false);
      setAllocationChangeReason('');
      setAllocationCategoryChoice('');

      setAllocationConfirming(false);
      setAllocationEmailSending(true);

      const linkedReg = getLinkedRegistrationForAbstractRecord(
        result.updatedAbstract,
        registrations
      );
      const emailResult = await sendOfficialPresentationAllocationEmail({
        abstract: result.updatedAbstract,
        registration: linkedReg,
        isResend: false,
      });

      const changePrefix =
        result.isCategoryChange && result.previousAllocationId
          ? `Category changed (${result.previousAllocationId} marked Superseded). `
          : '';

      if (emailResult.outcome === 'DUPLICATE_SUPPRESSED' || emailResult.duplicatePrevented) {
        const msg = `${changePrefix}Official Presentation Allocation saved as ${result.allocationId} (${result.category}), but email dispatch was Duplicate Suppressed (${emailResult.error || 'no new email sent'}).`;
        setAllocationModalFeedback({ type: 'warning', text: msg });
        setActionSuccessMsg(msg);
      } else if (
        emailResult.success &&
        emailResult.outcome === 'SENT' &&
        emailResult.newlySent
      ) {
        const msg = `${changePrefix}Official Presentation Allocation confirmed: ${result.allocationId} (${result.category}). Confirmation PDF email sent to presenting author.`;
        setAllocationModalFeedback({ type: 'success', text: msg });
        setActionSuccessMsg(msg);
      } else {
        const msg = `${changePrefix}Official Presentation Allocation saved as ${result.allocationId} (${result.category}), but confirmation email failed: ${
          emailResult.error || 'Email service unavailable'
        }. Use "Resend Allocation Email" below to retry.`;
        setAllocationModalFeedback({ type: 'warning', text: msg });
        setActionSuccessMsg(msg);
      }
    } catch (err: any) {
      const errMsg = err?.message || 'Failed to confirm official presentation allocation.';
      setAllocationModalFeedback({ type: 'error', text: errMsg });
    } finally {
      setAllocationConfirming(false);
      setAllocationEmailSending(false);
    }
  };

  const handleResendAllocationEmail = async (targetAbs: AbstractRecord) => {
    if (!isAbstractOfficiallyAllocated(targetAbs) || allocationConfirming || allocationEmailSending) {
      return;
    }
    setAllocationEmailSending(true);
    setAllocationModalFeedback(null);
    try {
      const linkedReg = getLinkedRegistrationForAbstractRecord(targetAbs, registrations);
      const isPostApprovalCategoryCorrection =
        Array.isArray(targetAbs.allocationHistory) && targetAbs.allocationHistory.length > 1;

      if (!isPostApprovalCategoryCorrection && targetAbs.status === 'Accepted') {
        // Guard against dispatching a separate allocation-only email for initial approvals;
        // initial acceptance & allocation are consolidated in abstract_acceptance (+ PDF).
        const accEventId = getAbstractAcceptedEventId(targetAbs);
        const retryRes = await retryEmailNotification({
          eventId: accEventId,
          eventType: 'abstract_acceptance',
          registration: linkedReg,
          abstract: targetAbs,
        });
        if (retryRes.status === 'Already Sent') {
          const msg = `Consolidated Acceptance & Allocation email (${targetAbs.presentationAllocationId}) was Already Sent previously (no new email sent).`;
          setAllocationModalFeedback({ type: 'warning', text: msg });
          setActionSuccessMsg(msg);
        } else if (retryRes.outcome === 'DUPLICATE_SUPPRESSED' || retryRes.duplicatePrevented) {
          const msg = `Consolidated Acceptance & Allocation email (${targetAbs.presentationAllocationId}) was Duplicate Suppressed (no new email sent).`;
          setAllocationModalFeedback({ type: 'warning', text: msg });
          setActionSuccessMsg(msg);
        } else if (retryRes.success) {
          const msg = `Consolidated Acceptance & Allocation email (${targetAbs.presentationAllocationId}) sent successfully with attached PDF.`;
          setAllocationModalFeedback({ type: 'success', text: msg });
          setActionSuccessMsg(msg);
        } else {
          const msg = `Failed to send consolidated acceptance email (${targetAbs.presentationAllocationId}): ${
            retryRes.error || 'Email service error'
          }`;
          setAllocationModalFeedback({ type: 'error', text: msg });
        }
        return;
      }

      const emailResult = await sendOfficialPresentationAllocationEmail({
        abstract: targetAbs,
        registration: linkedReg,
        isResend: true,
      });
      if (emailResult.outcome === 'DUPLICATE_SUPPRESSED' || emailResult.duplicatePrevented) {
        const msg = `Official Presentation Allocation Correction email (${targetAbs.presentationAllocationId}) was Duplicate Suppressed (no new email sent).`;
        setAllocationModalFeedback({ type: 'warning', text: msg });
        setActionSuccessMsg(msg);
      } else if (
        emailResult.success &&
        emailResult.outcome === 'SENT' &&
        emailResult.newlySent
      ) {
        const msg = `Official Presentation Allocation Correction email (${targetAbs.presentationAllocationId}) sent successfully with attached PDF.`;
        setAllocationModalFeedback({ type: 'success', text: msg });
        setActionSuccessMsg(msg);
      } else {
        const msg = `Failed to resend allocation correction email (${targetAbs.presentationAllocationId}): ${
          emailResult.error || 'Email service error'
        }`;
        setAllocationModalFeedback({ type: 'error', text: msg });
      }
    } finally {
      setAllocationEmailSending(false);
    }
  };

  // Step 1 of Unified Approval + Allocation: validate mandatory Presentation Category & eligibility, then show confirmation step
  const handleRequestApproveAndAllocate = () => {
    const targetAbs = liveSelectedAbs;
    if (!targetAbs || processingAction) return;

    setReviewModalError(null);

    if (targetAbs.status === 'Accepted') {
      setReviewModalError(
        `Abstract ${targetAbs.id} is already Approved${
          targetAbs.presentationAllocationId
            ? ` (Presentation ID: ${targetAbs.presentationAllocationId})`
            : ''
        }. Repeated approval is blocked.`
      );
      return;
    }

    if (targetAbs.status === 'Rejected') {
      setReviewModalError(
        `Abstract ${targetAbs.id} has status "Rejected" and cannot be approved or allocated a Presentation ID.`
      );
      return;
    }

    if (isAbstractOfficiallyAllocated(targetAbs)) {
      setReviewModalError(
        `Abstract ${targetAbs.id} already has an Active Presentation ID (${targetAbs.presentationAllocationId}).`
      );
      return;
    }

    if (!isValidOfficialAllocationCategory(reviewCategoryChoice)) {
      setReviewModalError(
        'Please select a Presentation Category (Oral Presentation, Poster Presentation, or E-Poster Presentation) before clicking Approve & Allocate.'
      );
      return;
    }

    setApproveConfirmStep(true);
  };

  // Step 2 of Unified Approval + Allocation: atomic approval + Presentation ID generation + allocation save
  const handleConfirmApproveAndAllocate = async () => {
    const targetAbs = liveSelectedAbs;
    if (!targetAbs || processingAction) return;
    if (inFlightAbstractApprovalIdsRef.current.has(targetAbs.id)) return;

    if (!isValidOfficialAllocationCategory(reviewCategoryChoice)) {
      setApproveConfirmStep(false);
      setReviewModalError(
        'Please select a Presentation Category (Oral Presentation, Poster Presentation, or E-Poster Presentation).'
      );
      return;
    }

    inFlightAbstractApprovalIdsRef.current.add(targetAbs.id);
    setProcessingAction(true);
    setReviewModalError(null);
    setActionSuccessMsg(null);

    try {
      const adminIdentity = user?.email || 'org.secy.cp@srmist.edu.in';
      const result = await approveAndAllocateAbstract({
        abstractId: targetAbs.id,
        category: reviewCategoryChoice as OfficialAllocationCategory,
        adminEmail: adminIdentity,
        reviewNotes: actionRemarks,
      });

      setSelectedAbs(result.updatedAbstract);
      setApproveConfirmStep(false);
      setReviewCategoryChoice('');
      setReviewModalSuccess({
        allocationId: result.allocationId,
        category: result.category,
        pdfStatus: undefined,
        emailStatus: 'Pending',
        emailError: null,
      });

      // Dispatch ONE consolidated acceptance & allocation email with ONE consolidated PDF attachment
      let emailNote = '';
      try {
        const linkedReg = getLinkedRegistrationForAbstractRecord(
          result.updatedAbstract,
          registrations
        );
        const emailResult = await triggerAbstractAcceptedEmail(result.updatedAbstract, linkedReg);
        const resolvedPdfStatus: 'Pending' | 'Generated' | 'Failed' =
          emailResult.acceptancePdfStatus === 'Generated'
            ? 'Generated'
            : emailResult.acceptancePdfStatus === 'Failed'
            ? 'Failed'
            : emailResult.acceptancePdfStatus === 'Pending'
            ? 'Pending'
            : result.updatedAbstract.acceptancePdfStatus === 'Generated'
            ? 'Generated'
            : result.updatedAbstract.acceptancePdfStatus === 'Failed'
            ? 'Failed'
            : 'Pending';

        if (emailResult.status === 'Already Sent') {
          setReviewModalSuccess({
            allocationId: result.allocationId,
            category: result.category,
            pdfStatus: resolvedPdfStatus,
            emailStatus: 'Already Sent',
            emailError:
              emailResult.error ||
              'Email was already sent previously; no new email sent.',
          });
          emailNote = ' Acceptance email was Already Sent previously (no new email sent).';
        } else if (emailResult.outcome === 'DUPLICATE_SUPPRESSED' || emailResult.duplicatePrevented) {
          setReviewModalSuccess({
            allocationId: result.allocationId,
            category: result.category,
            pdfStatus: resolvedPdfStatus,
            emailStatus: 'Duplicate Suppressed',
            emailError:
              emailResult.error ||
              'Duplicate suppressed by backend email engine; no new email sent.',
          });
          emailNote = ' Acceptance email was Duplicate Suppressed (no new email sent).';
        } else if (emailResult.success) {
          const sentPdfStatus: 'Pending' | 'Generated' | 'Failed' =
            emailResult.acceptancePdfStatus === 'Generated'
              ? 'Generated'
              : emailResult.acceptancePdfStatus === 'Failed'
              ? 'Failed'
              : 'Pending';
          setReviewModalSuccess({
            allocationId: result.allocationId,
            category: result.category,
            pdfStatus:
              emailResult.acceptancePdfStatus === 'Generated'
                ? 'Generated'
                : emailResult.acceptancePdfStatus === 'Failed'
                ? 'Failed'
                : 'Pending',
            emailStatus: 'Sent',
            emailError: null,
          });
          emailNote =
            sentPdfStatus === 'Generated'
              ? ' Consolidated acceptance PDF & email sent.'
              : sentPdfStatus === 'Failed'
              ? ' Consolidated acceptance email sent (PDF generation failed).'
              : ' Consolidated acceptance email sent (PDF status pending).';
        } else {
          const isPdfErr = (emailResult.error || '').toLowerCase().includes('pdf generation failed');
          setReviewModalSuccess({
            allocationId: result.allocationId,
            category: result.category,
            pdfStatus: isPdfErr ? 'Failed' : resolvedPdfStatus,
            emailStatus: 'Failed',
            emailError: emailResult.error || 'Email service unavailable.',
          });
          emailNote = ` Acceptance communication failed (${emailResult.error || 'upstream error'}) — Retry Available.`;
        }
      } catch (emailErr: any) {
        console.warn('Non-fatal Event 4 email dispatch error:', emailErr);
        const errMsg = emailErr?.message || 'Unexpected consolidated email error.';
        setReviewModalSuccess({
          allocationId: result.allocationId,
          category: result.category,
          pdfStatus:
            result.updatedAbstract.acceptancePdfStatus === 'Generated'
              ? 'Generated'
              : result.updatedAbstract.acceptancePdfStatus === 'Failed'
              ? 'Failed'
              : 'Pending',
          emailStatus: 'Failed',
          emailError: errMsg,
        });
        emailNote = ' Consolidated acceptance email failed — Retry Available.';
      }

      setSelectedAbsIds((prev) => {
        if (!prev.has(targetAbs.id)) return prev;
        const next = new Set(prev);
        next.delete(targetAbs.id);
        return next;
      });

      setActionSuccessMsg(
        `Abstract ${targetAbs.id} approved and allocated ${result.category} (Presentation ID: ${result.allocationId}).${emailNote}`
      );
    } catch (err: any) {
      console.error('Failed to approve and allocate abstract:', err);
      setApproveConfirmStep(false);
      setReviewModalError(
        err?.message || 'Failed to approve abstract and generate Presentation ID. No changes were committed.'
      );
    } finally {
      inFlightAbstractApprovalIdsRef.current.delete(targetAbs.id);
      setProcessingAction(false);
    }
  };

  // Non-approval Abstract Review Status Update (Under Review / Rejected — NEVER approves or touches allocation counters)
  const handleUpdateAbstractStatus = async (
    targetStatus: 'Submitted' | 'Under Review' | 'Rejected'
  ) => {
    const targetAbs = liveSelectedAbs;
    if (!targetAbs || processingAction) return;
    if (targetAbs.status === 'Accepted') {
      setReviewModalError(
        'This abstract has already been Approved and allocated a Presentation ID and cannot be reverted here.'
      );
      return;
    }

    setProcessingAction(true);
    setReviewModalError(null);
    try {
      const adminIdentity = user?.email || 'org.secy.cp@srmist.edu.in';
      const timestamp = new Date().toISOString();
      const reviewNote =
        actionRemarks.trim() ||
        (targetStatus === 'Rejected'
          ? 'Abstract not accepted during review.'
          : `Status updated to ${targetStatus}`);

      await updateDoc(doc(db, 'abstractSubmissions', targetAbs.id), {
        status: targetStatus,
        reviewNotes: reviewNote,
        reviewedBy: adminIdentity,
        reviewedAt: timestamp,
        updatedAt: timestamp,
      });

      setSelectedAbsIds((prev) => {
        if (!prev.has(targetAbs.id)) return prev;
        const next = new Set(prev);
        next.delete(targetAbs.id);
        return next;
      });

      setActionSuccessMsg(
        `Abstract ${targetAbs.id} status successfully updated to "${targetStatus}".`
      );
      setSelectedAbs(null);
      setActionRemarks('');
      setReviewCategoryChoice('');
      setApproveConfirmStep(false);
    } catch (err: any) {
      console.error('Failed to update abstract review status:', err);
      setReviewModalError(err?.message || 'Error updating abstract review status in Firestore.');
    } finally {
      setProcessingAction(false);
    }
  };

  // Inline Sticky-Column Individual Abstract Rejection (unchanged — never generates Presentation ID or increments counters)
  const handleQuickAbstractDecision = async (
    abs: AbstractRecord,
    targetStatus: 'Rejected'
  ) => {
    if (processingAction || bulkProcessing) return;
    if (abs.status === 'Accepted') {
      setActionSuccessMsg(
        `Abstract ${abs.id} is already Approved (${abs.presentationAllocationId || 'Allocated'}) and cannot be quick-rejected.`
      );
      return;
    }
    setProcessingAction(true);
    setActionSuccessMsg(null);
    try {
      const adminIdentity = user?.email || 'org.secy.cp@srmist.edu.in';
      const timestamp = new Date().toISOString();
      const reviewNote = abs.reviewNotes?.trim() || 'Abstract not accepted during review.';

      await updateDoc(doc(db, 'abstractSubmissions', abs.id), {
        status: targetStatus,
        reviewNotes: reviewNote,
        reviewedBy: adminIdentity,
        reviewedAt: timestamp,
        updatedAt: timestamp,
      });

      setSelectedAbsIds((prev) => {
        if (!prev.has(abs.id)) return prev;
        const next = new Set(prev);
        next.delete(abs.id);
        return next;
      });

      setActionSuccessMsg(`Abstract ${abs.id} rejected.`);
    } catch (err: any) {
      console.error('Failed to reject abstract:', err);
      setActionSuccessMsg(`Error updating abstract ${abs.id}: ${err.message || 'Firestore error'}`);
    } finally {
      setProcessingAction(false);
    }
  };

  // Helper: evaluate whether a registration is eligible for bulk approval (respects settled state + duplicate UTR/ID guards)
  const evaluateRegistrationBulkEligibility = (
    selectedIds: Set<string>,
    action: 'approve' | 'reject'
  ) => {
    const selectedRecords = registrations.filter((r) => selectedIds.has(r.id));
    const eligible: RegistrationRecord[] = [];
    let skippedSettledCount = 0;
    let skippedDuplicateGuardCount = 0;

    for (const reg of selectedRecords) {
      if (!isRegistrationBulkEligible(reg)) {
        skippedSettledCount += 1;
        continue;
      }

      if (action === 'approve') {
        const regFlags = fullDuplicateAudit.registrationFlagsByDocId.get(reg.id) || [];
        const hasDupRegId = regFlags.some((g) => g.type === 'duplicate_reg_id');
        const utrConflicts = getConflictingRegistrationsForRecord(
          reg,
          registrations,
          duplicateUtrAnalysis
        );
        if (hasDupRegId || utrConflicts.length > 0) {
          skippedDuplicateGuardCount += 1;
          continue;
        }
      }

      eligible.push(reg);
    }

    return {
      totalSelected: selectedRecords.length,
      eligible,
      skippedSettledCount,
      skippedDuplicateGuardCount,
    };
  };

  const openBulkRegistrationConfirm = (action: 'approve' | 'reject') => {
    const summary = evaluateRegistrationBulkEligibility(selectedRegIds, action);
    if (summary.totalSelected === 0) return;
    setBulkActionRemarks('');
    setBulkProgressText(null);
    setBulkConfirmConfig({
      entity: 'registrations',
      action,
      totalSelected: summary.totalSelected,
      eligibleCount: summary.eligible.length,
      skippedSettledCount: summary.skippedSettledCount,
      skippedDuplicateGuardCount: summary.skippedDuplicateGuardCount,
      previewLabels: summary.eligible.map((r) => r.registrationId || r.id),
    });
  };

  const openBulkAbstractConfirm = (action: 'reject') => {
    const selectedRecords = abstracts.filter((a) => selectedAbsIds.has(a.id));
    if (selectedRecords.length === 0) return;
    const eligible = selectedRecords.filter((a) => isAbstractBulkEligible(a));
    const skippedSettledCount = selectedRecords.length - eligible.length;

    setBulkActionRemarks('');
    setBulkProgressText(null);
    setBulkConfirmConfig({
      entity: 'abstracts',
      action,
      totalSelected: selectedRecords.length,
      eligibleCount: eligible.length,
      skippedSettledCount,
      skippedDuplicateGuardCount: 0,
      previewLabels: eligible.map((a) => a.id),
    });
  };

  // Executes confirmed bulk approval/rejection strictly on eligible records,
  // reusing existing verification/update functions, idempotent email dispatch, and immutable audit logs.
  const executeBulkConfirmedAction = async () => {
    if (!bulkConfirmConfig || bulkProcessing) return;
    const { entity, action } = bulkConfirmConfig;
    const adminIdentity = user?.email || 'org.secy.cp@srmist.edu.in';
    const customNote = bulkActionRemarks.trim();

    setBulkProcessing(true);
    setActionSuccessMsg(null);

    try {
      if (entity === 'registrations') {
        const { eligible, skippedSettledCount, skippedDuplicateGuardCount } =
          evaluateRegistrationBulkEligibility(selectedRegIds, action);
        const totalSkipped = skippedSettledCount + skippedDuplicateGuardCount;

        if (eligible.length === 0) {
          setActionSuccessMsg(
            `No eligible pending registrations to ${action}. ${totalSkipped} selected record(s) were skipped.`
          );
          setBulkConfirmConfig(null);
          return;
        }

        const succeededIds: string[] = [];
        const failedIds: string[] = [];
        let emailsSent = 0;
        let emailsDuplicatePrevented = 0;
        let emailsFailed = 0;

        for (let i = 0; i < eligible.length; i += 1) {
          const reg = eligible[i];
          const label = reg.registrationId || reg.id;
          setBulkProgressText(
            `${action === 'approve' ? 'Approving' : 'Rejecting'} registration ${i + 1} of ${eligible.length} (${label})...`
          );

          try {
            if (action === 'approve') {
              const remarksText =
                customNote || 'Payment verified by Org. Secretary (Bulk approval).';
              const allocatedId = await verifyPaymentAndAllocateRegId(
                reg.id,
                adminIdentity,
                remarksText
              );
              const nowIso = new Date().toISOString();
              const verifiedSnapshot: RegistrationRecord = {
                ...reg,
                registrationId: allocatedId,
                paymentStatus: 'Verified',
                registrationStatus: 'Approved',
                adminRemarks: remarksText,
                verifiedBy: adminIdentity,
                verifiedAt: nowIso,
                updatedAt: nowIso,
              };

              try {
                const emailRes = await triggerRegistrationConfirmedEmail(verifiedSnapshot);
                if (emailRes.outcome === 'DUPLICATE_SUPPRESSED' || emailRes.duplicatePrevented) {
                  emailsDuplicatePrevented += 1;
                } else if (emailRes.success) {
                  emailsSent += 1;
                } else {
                  emailsFailed += 1;
                }
              } catch {
                emailsFailed += 1;
              }
              succeededIds.push(allocatedId);
            } else {
              const timestamp = new Date().toISOString();
              await updateDoc(doc(db, 'registrations', reg.id), {
                paymentStatus: 'Rejected',
                registrationStatus: 'Rejected',
                adminRemarks:
                  customNote || 'Payment transaction reference unverified (Bulk rejection).',
                verifiedBy: adminIdentity,
                verifiedAt: timestamp,
                updatedAt: timestamp,
              });
              succeededIds.push(label);
            }
          } catch (err) {
            console.error(`[Bulk Registration ${action}] Failed for ${label}:`, err);
            failedIds.push(label);
          }
        }

        // Write immutable audit trail entry for bulk registration action
        if (succeededIds.length > 0) {
          try {
            const auditId = `BULK_${action.toUpperCase()}_REG_${Date.now()}`;
            await setDoc(doc(db, 'adminAuditLogs', auditId), {
              id: auditId,
              adminEmail: adminIdentity,
              action:
                action === 'approve'
                  ? 'BULK_APPROVE_REGISTRATIONS'
                  : 'BULK_REJECT_REGISTRATIONS',
              targetId: succeededIds.slice(0, 20).join(', '),
              details: `Bulk ${action}d ${succeededIds.length} registration(s): ${succeededIds.join(', ')}.${
                totalSkipped > 0 ? ` Skipped: ${totalSkipped}.` : ''
              }${failedIds.length > 0 ? ` Failed: ${failedIds.join(', ')}.` : ''}${
                customNote ? ` Remarks: ${customNote}` : ''
              }`,
              timestamp: new Date().toISOString(),
            });
          } catch (auditErr) {
            console.warn('Non-fatal bulk registration audit log warning:', auditErr);
          }
        }

        // Remove succeeded items from selection
        const succeededDocIds = new Set(
          eligible
            .filter((r) => !failedIds.includes(r.registrationId || r.id))
            .map((r) => r.id)
        );
        setSelectedRegIds((prev) => {
          const next = new Set(prev);
          succeededDocIds.forEach((id) => next.delete(id));
          return next;
        });

        const emailSummary =
          action === 'approve'
            ? ` Emails: ${emailsSent} sent${
                emailsDuplicatePrevented > 0
                  ? `, ${emailsDuplicatePrevented} already sent`
                  : ''
              }${emailsFailed > 0 ? `, ${emailsFailed} failed (use Retry)` : ''}.`
            : '';

        setActionSuccessMsg(
          `Bulk ${action === 'approve' ? 'approval' : 'rejection'} complete: ${
            succeededIds.length
          } registration(s) updated${
            totalSkipped > 0 ? `, ${totalSkipped} skipped` : ''
          }${failedIds.length > 0 ? `, ${failedIds.length} failed` : ''}.${emailSummary}`
        );
      } else {
        // Bulk Abstracts Rejection only (Approval requires individual category selection + atomic Presentation ID allocation)
        const selectedRecords = abstracts.filter((a) => selectedAbsIds.has(a.id));
        const eligible = selectedRecords.filter((a) => isAbstractBulkEligible(a));
        const totalSkipped = selectedRecords.length - eligible.length;

        if (eligible.length === 0) {
          setActionSuccessMsg(
            `No eligible pending abstracts to reject. ${totalSkipped} already settled abstract(s) were skipped.`
          );
          setBulkConfirmConfig(null);
          return;
        }

        const succeededIds: string[] = [];
        const failedIds: string[] = [];

        for (let i = 0; i < eligible.length; i += 1) {
          const abs = eligible[i];
          setBulkProgressText(
            `Rejecting abstract ${i + 1} of ${eligible.length} (${abs.id})...`
          );

          try {
            const timestamp = new Date().toISOString();
            const reviewNote =
              customNote || 'Abstract not accepted during review (Bulk rejection).';

            await updateDoc(doc(db, 'abstractSubmissions', abs.id), {
              status: 'Rejected',
              reviewNotes: reviewNote,
              reviewedBy: adminIdentity,
              reviewedAt: timestamp,
              updatedAt: timestamp,
            });

            succeededIds.push(abs.id);
          } catch (err) {
            console.error(`[Bulk Abstract reject] Failed for ${abs.id}:`, err);
            failedIds.push(abs.id);
          }
        }

        // Write immutable audit trail entry for bulk abstract rejection
        if (succeededIds.length > 0) {
          try {
            const auditId = `BULK_REJECT_ABS_${Date.now()}`;
            await setDoc(doc(db, 'adminAuditLogs', auditId), {
              id: auditId,
              adminEmail: adminIdentity,
              action: 'BULK_REJECT_ABSTRACTS',
              targetId: succeededIds.slice(0, 20).join(', '),
              details: `Bulk rejected ${succeededIds.length} abstract(s): ${succeededIds.join(', ')}.${
                totalSkipped > 0 ? ` Skipped: ${totalSkipped}.` : ''
              }${failedIds.length > 0 ? ` Failed: ${failedIds.join(', ')}.` : ''}${
                customNote ? ` Notes: ${customNote}` : ''
              }`,
              timestamp: new Date().toISOString(),
            });
          } catch (auditErr) {
            console.warn('Non-fatal bulk abstract audit log warning:', auditErr);
          }
        }

        const succeededSet = new Set(succeededIds);
        setSelectedAbsIds((prev) => {
          const next = new Set(prev);
          succeededSet.forEach((id) => next.delete(id));
          return next;
        });

        setActionSuccessMsg(
          `Bulk rejection complete: ${
            succeededIds.length
          } abstract(s) updated${
            totalSkipped > 0 ? `, ${totalSkipped} skipped` : ''
          }${failedIds.length > 0 ? `, ${failedIds.length} failed` : ''}.`
        );
      }

      setBulkConfirmConfig(null);
      setBulkActionRemarks('');
    } finally {
      setBulkProcessing(false);
      setBulkProgressText(null);
    }
  };

  // Individual Registration Deletion
  const confirmDeleteRegistration = async () => {
    if (!regToDelete) return;
    setProcessingAction(true);
    try {
      const adminIdentity = user?.email || 'org.secy.cp@srmist.edu.in';
      await deleteRegistrationRecord(
        regToDelete.id,
        regToDelete.linkedAbstractId,
        deleteBothLinked,
        regToDelete.registrationId,
        adminIdentity
      );
      setRegToDelete(null);
      setActionSuccessMsg('Registration record successfully deleted and logged to audit trail.');
    } catch (err: any) {
      console.error('Error deleting registration:', err);
      alert('Error deleting registration from Firestore.');
    } finally {
      setProcessingAction(false);
    }
  };

  // Individual Abstract Deletion (Unlinks Registration)
  const confirmDeleteAbstract = async () => {
    if (!absToDelete) return;
    setProcessingAction(true);
    try {
      const adminIdentity = user?.email || 'org.secy.cp@srmist.edu.in';
      await deleteAbstractRecord(
        absToDelete.id,
        absToDelete.registrationDocId,
        absToDelete.registrationId,
        adminIdentity
      );
      setAbsToDelete(null);
      setActionSuccessMsg(
        `Abstract ${absToDelete.id} successfully deleted. Registration ${absToDelete.registrationId} has been unlinked and is eligible for abstract resubmission.`
      );
    } catch (err: any) {
      console.error('Error deleting abstract:', err);
      alert('Error deleting abstract from Firestore.');
    } finally {
      setProcessingAction(false);
    }
  };

  // Toggle Test / Live Record Flag
  const toggleRecordType = async (collectionName: 'registrations' | 'abstractSubmissions', docId: string, currentType?: string) => {
    const newType = currentType === 'test' ? 'live' : 'test';
    try {
      await updateDoc(doc(db, collectionName, docId), {
        recordType: newType,
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      console.error('Error updating record type:', err);
    }
  };

  // Secure Password Update (verifies current password via reauthentication and updates existing account)
  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordChangeMsg(null);
    setIsChangingPassword(true);

    try {
      const result = await changeAuthenticatedAdminPassword(auth.currentUser, {
        currentPassword: currentPasswordInput,
        newPassword: newPasswordInput,
        confirmPassword: confirmPasswordInput,
      });

      if (result.ok) {
        setPasswordChangeMsg({
          type: 'success',
          text: 'Your Org. Secretary password has been updated successfully. Use your new password for all future logins.',
        });
        setCurrentPasswordInput('');
        setNewPasswordInput('');
        setConfirmPasswordInput('');
      } else {
        setPasswordChangeMsg({ type: 'error', text: result.error });
      }
    } finally {
      setIsChangingPassword(false);
    }
  };

  // Safely classify or update a registration's Institution Category (without altering other fields)
  const handleUpdateRegistrationInstitutionCategory = async (
    reg: RegistrationRecord,
    category: InstitutionCategoryValue
  ) => {
    if (updatingInstCatId) return;
    setUpdatingInstCatId(reg.id);
    setActionSuccessMsg(null);
    try {
      const adminIdentity = user?.email || 'org.secy.cp@srmist.edu.in';
      const timestamp = new Date().toISOString();

      await updateDoc(doc(db, 'registrations', reg.id), {
        institutionCategory: category,
        updatedBy: adminIdentity,
        updatedAt: timestamp,
      });

      setSelectedReg((prev) =>
        prev && prev.id === reg.id
          ? { ...prev, institutionCategory: category, updatedAt: timestamp }
          : prev
      );

      setActionSuccessMsg(
        `Institution category for ${reg.fullName} (${reg.registrationId || reg.id}) set to ${
          category === 'internal' ? 'Internal' : 'External'
        }.`
      );
    } catch (err: any) {
      console.error('Failed to update institution category:', err);
      handleFirestoreError(err, OperationType.UPDATE, `registrations/${reg.id}`);
    } finally {
      setUpdatingInstCatId(null);
    }
  };

  // Download submitted abstracts compiled into a single Word (.docx) document
  const handleDownloadAllAbstractsWord = async (forceAll = false) => {
    if (exportingWord) return;
    setExportingWord(true);
    setWordExportFeedback(null);

    const effectiveFilter: InstitutionFilterValue = forceAll ? 'all' : absInstitutionFilter;
    const targetFilename =
      effectiveFilter === 'internal'
        ? 'SRM_Conference_2027_Internal_Abstracts.docx'
        : effectiveFilter === 'external'
        ? 'SRM_Conference_2027_External_Abstracts.docx'
        : ABSTRACT_WORD_FILENAME;

    try {
      const result = await exportAllAbstractsToWord(visibleAbstracts, targetFilename, {
        registrations,
        institutionFilter: effectiveFilter,
      });

      if (result.empty) {
        setWordExportFeedback({
          type: 'warning',
          title: 'No Matching Abstracts Available',
          message:
            effectiveFilter === 'all'
              ? 'There are currently no submitted abstract records available in Abstract Management to compile into a Word document.'
              : `No submitted abstracts currently match the ${
                  effectiveFilter === 'internal' ? 'Internal Participants' : 'External Participants'
                } institution filter.`,
        });
        return;
      }

      if (result.flaggedOverflowIds.length > 0) {
        setWordExportFeedback({
          type: 'warning',
          title: 'Word Document Downloaded (Long Abstract Notice)',
          message: `Compiled ${result.totalAbstracts} abstracts across ${result.totalPages} pages into ${result.filename}. However, ${result.flaggedOverflowIds.length} abstract(s) contain unusually long text that may exceed one A4 page in Word.`,
          flaggedIds: result.flaggedOverflowIds,
        });
      } else {
        setWordExportFeedback({
          type: 'success',
          title: 'Word Compilation Complete',
          message: `Successfully compiled ${result.totalAbstracts} submitted abstract(s) (${result.totalPages} pages, 1 abstract per A4 page) and downloaded ${result.filename}.`,
        });
      }
    } catch (err: any) {
      console.error('Error compiling abstracts to Word:', err);
      setWordExportFeedback({
        type: 'error',
        title: 'Word Compilation Failed',
        message:
          err?.message ||
          'Unable to compile abstracts into a Word document at this moment. No database records were altered.',
      });
    } finally {
      setExportingWord(false);
    }
  };

  // Filtered Datasets based on record type
  const filterByRecordType = <T extends { recordType?: string }>(items: T[]) => {
    if (recordTypeFilter === 'all') return items;
    return items.filter((item) => (item.recordType || 'live') === recordTypeFilter);
  };

  const visibleRegistrations = filterByRecordType(registrations);
  const visibleAbstracts = filterByRecordType(abstracts);
  const visibleEmailLogs = filterByRecordType(emailLogs);

  const emailLogMap = useMemo(() => {
    const map = new Map<string, EmailLogRecord>();
    for (const log of emailLogs) {
      map.set(log.eventId || log.id, log);
    }
    return map;
  }, [emailLogs]);

  const normalizeLogStatus = normalizeAdminEmailLogStatus;
  const getConsolidatedAcceptanceCommStatus = resolveConsolidatedAcceptanceCommStatus;

  const emailDeliverySummary = useMemo(() => {
    const types: EmailEventType[] = [
      'registration_received',
      'registration_confirmation',
      'abstract_confirmation',
      'abstract_acceptance',
    ];
    const counts: Record<
      EmailEventType,
      {
        sent: number;
        alreadySent: number;
        failed: number;
        duplicateSuppressed: number;
        pending: number;
      }
    > = {
      registration_received: { sent: 0, alreadySent: 0, failed: 0, duplicateSuppressed: 0, pending: 0 },
      registration_confirmation: { sent: 0, alreadySent: 0, failed: 0, duplicateSuppressed: 0, pending: 0 },
      abstract_confirmation: { sent: 0, alreadySent: 0, failed: 0, duplicateSuppressed: 0, pending: 0 },
      abstract_acceptance: { sent: 0, alreadySent: 0, failed: 0, duplicateSuppressed: 0, pending: 0 },
    };

    for (const log of visibleEmailLogs) {
      if (!types.includes(log.type)) continue;
      const st = normalizeLogStatus(log);
      if (st === 'Sent') counts[log.type].sent += 1;
      else if (st === 'Already Sent') counts[log.type].alreadySent += 1;
      else if (st === 'Duplicate Suppressed') counts[log.type].duplicateSuppressed += 1;
      else if (st === 'Failed') counts[log.type].failed += 1;
      else if (st === 'Pending') counts[log.type].pending += 1;
    }

    const failedLogs = visibleEmailLogs.filter((log) => {
      if (!types.includes(log.type)) return false;
      const st = normalizeLogStatus(log);
      return st === 'Failed';
    });

    return { counts, failedLogs };
  }, [visibleEmailLogs]);

  const handleRetryOrSendEmail = async (params: {
    eventId: string;
    eventType: EmailEventType;
    registration?: RegistrationRecord;
    abstract?: AbstractRecord;
  }) => {
    if (retryingEmailEventId) return;
    setRetryingEmailEventId(params.eventId);
    setActionSuccessMsg(null);

    try {
      let resolvedReg = params.registration;
      let resolvedAbs = params.abstract;

      const parsedInstanceId = extractInstanceIdFromEventId(params.eventId);

      if (!resolvedAbs && (params.eventType === 'abstract_confirmation' || params.eventType === 'abstract_acceptance')) {
        const log = emailLogMap.get(params.eventId);
        const absId = log?.abstractId || log?.referenceId;
        if (absId) {
          resolvedAbs = abstracts.find((a) => {
            if (a.id.toUpperCase() !== absId.toUpperCase()) return false;
            if (parsedInstanceId) {
              return (a.abstractInstanceId || '').toUpperCase() === parsedInstanceId;
            }
            return true;
          });
        }
      }

      if (!resolvedReg) {
        if (resolvedAbs) {
          resolvedReg = getLinkedRegistrationForAbstractRecord(resolvedAbs, registrations);
        } else {
          const log = emailLogMap.get(params.eventId);
          const regKey = (log?.registrationId || log?.referenceId || '').toUpperCase();
          const regDocKey = log?.regDocId;
          resolvedReg = registrations.find((r) => {
            const matchesSeq =
              (regDocKey && r.id === regDocKey) ||
              (r.registrationId && r.registrationId.toUpperCase() === regKey) ||
              r.id.toUpperCase() === regKey;
            if (!matchesSeq) return false;
            if (parsedInstanceId) {
              return (r.registrationInstanceId || '').toUpperCase() === parsedInstanceId;
            }
            return true;
          });
        }
      }

      const result = await retryEmailNotification({
        eventId: params.eventId,
        eventType: params.eventType,
        registration: resolvedReg,
        abstract: resolvedAbs,
      });

      const label = EMAIL_EVENT_LABELS[params.eventType] || params.eventType;
      if (result.status === 'Already Sent') {
        setActionSuccessMsg(
          `${label} email (${params.eventId}) was Already Sent previously (no new email dispatched).`
        );
      } else if (result.outcome === 'DUPLICATE_SUPPRESSED' || result.duplicatePrevented) {
        setActionSuccessMsg(
          `${label} email (${params.eventId}) was Duplicate Suppressed by backend email engine (no new email dispatched).`
        );
      } else if (result.success) {
        setActionSuccessMsg(`${label} email (${params.eventId}) sent successfully.`);
      } else {
        setActionSuccessMsg(
          `${label} email (${params.eventId}) retry failed: ${result.error || 'Email service unavailable.'}`
        );
      }
    } finally {
      setRetryingEmailEventId(null);
    }
  };

  // Real-time Registration Institution Breakdown (across ALL registrants including non-presenting delegates)
  const regInstitutionStats = useMemo(
    () => computeRegistrationInstitutionStats(visibleRegistrations),
    [visibleRegistrations]
  );

  // Real-time PharmaQuest Registrations Count (uses exact same criteria as PharmaQuest filter; respects recordTypeFilter)
  const pharmaQuestStats = useMemo(
    () => computePharmaQuestStats(visibleRegistrations),
    [visibleRegistrations]
  );

  // Real-time Food Preference Summary (strictly Offline registrations only; Online excluded)
  const foodPreferenceStats = useMemo(
    () => computeFoodPreferenceStats(visibleRegistrations),
    [visibleRegistrations]
  );

  // Filtered Registrations Table
  const filteredRegistrations = visibleRegistrations.filter((r) => {
    const q = regSearchQuery.trim().toLowerCase();
    const matchesSearch =
      !q ||
      (r.registrationId && r.registrationId.toLowerCase().includes(q)) ||
      r.id.toLowerCase().includes(q) ||
      r.fullName.toLowerCase().includes(q) ||
      formatParticipantDisplayName(r).toLowerCase().includes(q) ||
      r.email.toLowerCase().includes(q) ||
      r.institution.toLowerCase().includes(q) ||
      r.transactionReference.toLowerCase().includes(q);

    const matchesStatus =
      regStatusFilter === 'all' ||
      r.paymentStatus === regStatusFilter ||
      r.registrationStatus === regStatusFilter;

    const matchesCategory =
      regCategoryFilter === 'all' || r.category === regCategoryFilter;

    const matchesInstitution =
      regInstitutionFilter === 'all' ||
      normalizeInstitutionCategory(r.institutionCategory) === regInstitutionFilter;

    const matchesParticipationMode =
      regParticipationModeFilter === 'all' ||
      classifyParticipationMode(r) === regParticipationModeFilter;

    const matchesFoodPreference = matchesFoodPreferenceFilter(
      r,
      regFoodPreferenceFilter
    );

    const matchesPharmaQuest =
      regPharmaQuestFilter === 'all' || isPharmaQuestRegistration(r);

    const regFlags = fullDuplicateAudit.registrationFlagsByDocId.get(r.id) || [];
    const matchesDuplicateFilter =
      regDuplicateFilter === 'all'
        ? true
        : regDuplicateFilter === 'any_flagged'
        ? regFlags.length > 0
        : regDuplicateFilter === 'duplicate_utr'
        ? duplicateUtrAnalysis.conflictingRecordIds.has(r.id)
        : regDuplicateFilter === 'duplicate_contact'
        ? regFlags.some(
            (g) =>
              g.type === 'duplicate_reg_id' ||
              g.type === 'duplicate_email' ||
              g.type === 'duplicate_mobile'
          )
        : regFlags.some(
            (g) => g.type === 'similar_name' || g.type === 'same_name_institution'
          );

    return (
      matchesSearch &&
      matchesStatus &&
      matchesCategory &&
      matchesInstitution &&
      matchesParticipationMode &&
      matchesFoodPreference &&
      matchesPharmaQuest &&
      matchesDuplicateFilter
    );
  });

  // Reset Registration pagination to Page 1 whenever filters or page size change
  useEffect(() => {
    setRegPage(1);
  }, [
    recordTypeFilter,
    regSearchQuery,
    regStatusFilter,
    regCategoryFilter,
    regInstitutionFilter,
    regParticipationModeFilter,
    regFoodPreferenceFilter,
    regPharmaQuestFilter,
    regDuplicateFilter,
    regPageSize,
  ]);

  const regTotalPages = Math.max(1, Math.ceil(filteredRegistrations.length / regPageSize));
  const safeRegPage = Math.min(regPage, regTotalPages);
  const paginatedRegistrations = useMemo(() => {
    const start = (safeRegPage - 1) * regPageSize;
    return filteredRegistrations.slice(start, start + regPageSize);
  }, [filteredRegistrations, safeRegPage, regPageSize]);

  // Real-time Scientific Presentation Dashboard metrics (recalculates on any Firestore snapshot change or institution filter change)
  const presentationMetrics = useMemo(
    () => computePresentationDashboardMetrics(visibleRegistrations, visibleAbstracts, absInstitutionFilter),
    [visibleRegistrations, visibleAbstracts, absInstitutionFilter]
  );

  // Real-time Abstract Overview Summary (4 top cards + Oral/Poster + all 7 tracks; respects recordType & institution scope)
  const scopedAbstractsForSummary = useMemo(() => {
    if (absInstitutionFilter === 'all') return visibleAbstracts;
    return visibleAbstracts.filter((a) => {
      const linkedReg = getLinkedRegistrationForAbstractRecord(a, registrations);
      return normalizeInstitutionCategory(linkedReg?.institutionCategory) === absInstitutionFilter;
    });
  }, [visibleAbstracts, absInstitutionFilter, registrations]);

  const abstractOverviewSummary = useMemo(
    () => computeAbstractOverviewSummary(scopedAbstractsForSummary),
    [scopedAbstractsForSummary]
  );

  // Dashboard card click handlers
  const handleSelectPresentationCardFilter = (
    target: Exclude<PresentationDashboardFilter, 'all' | 'pending_all' | 'not_submitted' | 'awaiting_decision'>
  ) => {
    if (presentationDashboardFilter === target) {
      setPresentationDashboardFilter('all');
    } else {
      setPresentationDashboardFilter(target);
      setAbsStatusFilter('all');
    }
    setShowPendingBreakdown(false);
  };

  const handleTogglePendingCard = () => {
    const isPendingFilterActive =
      presentationDashboardFilter === 'pending_all' ||
      presentationDashboardFilter === 'not_submitted' ||
      presentationDashboardFilter === 'awaiting_decision';

    if (!showPendingBreakdown) {
      setShowPendingBreakdown(true);
      setPresentationDashboardFilter('pending_all');
      setAbsStatusFilter('all');
    } else if (
      presentationDashboardFilter === 'not_submitted' ||
      presentationDashboardFilter === 'awaiting_decision'
    ) {
      setPresentationDashboardFilter('pending_all');
    } else if (isPendingFilterActive) {
      setShowPendingBreakdown(false);
      setPresentationDashboardFilter('all');
    } else {
      setShowPendingBreakdown(false);
    }
  };

  const handleSelectPendingSubFilter = (
    subFilter: 'not_submitted' | 'awaiting_decision' | 'pending_all'
  ) => {
    setShowPendingBreakdown(true);
    setAbsStatusFilter('all');
    if (presentationDashboardFilter === subFilter && subFilter !== 'pending_all') {
      setPresentationDashboardFilter('pending_all');
    } else {
      setPresentationDashboardFilter(subFilter);
    }
  };

  const handleClearPresentationFilter = () => {
    setPresentationDashboardFilter('all');
    setShowPendingBreakdown(false);
    setAbsStatusFilter('all');
  };

  // Filtered Abstracts Table (supports search across ID, title, author, email, institution + Track, Type, Status, PharmaQuest, Institution)
  const filteredAbstracts = visibleAbstracts.filter((a) => {
    const q = absSearchQuery.trim().toLowerCase();
    const author = a.presentingAuthor || {};
    const linkedReg = getLinkedRegistrationForAbstractRecord(a, registrations);

    const matchesSearch =
      !q ||
      a.id.toLowerCase().includes(q) ||
      (a.presentationAllocationId && a.presentationAllocationId.toLowerCase().includes(q)) ||
      (a.registrationId && a.registrationId.toLowerCase().includes(q)) ||
      a.title.toLowerCase().includes(q) ||
      (author.fullName && author.fullName.toLowerCase().includes(q)) ||
      (author.name && author.name.toLowerCase().includes(q)) ||
      (author.email && author.email.toLowerCase().includes(q)) ||
      (author.affiliation && author.affiliation.toLowerCase().includes(q)) ||
      (author.institution && author.institution.toLowerCase().includes(q)) ||
      (linkedReg?.institution && linkedReg.institution.toLowerCase().includes(q));

    const matchesStatus =
      absStatusFilter === 'all'
        ? true
        : absStatusFilter === 'pending'
        ? a.status !== 'Accepted' && a.status !== 'Rejected'
        : a.status === absStatusFilter;

    const canonicalAbsTrack = resolveCanonicalTrackId(a.trackId);
    const matchesTrack =
      absTrackFilter === 'all' ||
      a.trackId === absTrackFilter ||
      canonicalAbsTrack === absTrackFilter;

    const matchesType =
      absTypeFilter === 'all' ||
      classifyAbstractPresentationType(a) === absTypeFilter;

    const matchesPharmaQuest =
      absPharmaQuestFilter === 'all' || isPharmaQuestRegistration(linkedReg);

    // Resolve institution classification strictly via linked Registration ID (never author affiliation)
    const linkedInstitutionCat = normalizeInstitutionCategory(linkedReg?.institutionCategory);
    const matchesInstitution =
      absInstitutionFilter === 'all' || linkedInstitutionCat === absInstitutionFilter;

    const allocFilterKey = getAllocationFilterCategoryKey(a);
    const matchesOfficialAllocation =
      absAllocationFilter === 'all'
        ? true
        : absAllocationFilter === 'allocated'
        ? isAbstractOfficiallyAllocated(a)
        : absAllocationFilter === 'not_allocated'
        ? !isAbstractOfficiallyAllocated(a)
        : allocFilterKey === absAllocationFilter;

    let matchesDashboardCard = true;
    if (presentationDashboardFilter === 'submitted') {
      matchesDashboardCard = presentationMetrics.submittedAbstractIdSet.has(a.id);
    } else if (presentationDashboardFilter === 'awaiting_decision') {
      matchesDashboardCard = presentationMetrics.awaitingDecisionAbstractIdSet.has(a.id);
    } else if (presentationDashboardFilter === 'accepted') {
      matchesDashboardCard = presentationMetrics.acceptedAbstractIdSet.has(a.id);
    } else if (presentationDashboardFilter === 'rejected') {
      matchesDashboardCard = presentationMetrics.rejectedAbstractIdSet.has(a.id);
    } else if (presentationDashboardFilter === 'oral_allotted') {
      matchesDashboardCard = presentationMetrics.oralAllottedAbstractIdSet.has(a.id);
    } else if (presentationDashboardFilter === 'poster_allotted') {
      matchesDashboardCard = presentationMetrics.posterAllottedAbstractIdSet.has(a.id);
    } else if (presentationDashboardFilter === 'eposter_allotted') {
      matchesDashboardCard = presentationMetrics.eposterAllottedAbstractIdSet.has(a.id);
    }

    const matchesFlaggedAbstracts =
      !showFlaggedAbstractsOnly || fullDuplicateAudit.flaggedAbstractDocIds.has(a.id);

    return (
      matchesSearch &&
      matchesStatus &&
      matchesTrack &&
      matchesType &&
      matchesPharmaQuest &&
      matchesInstitution &&
      matchesOfficialAllocation &&
      matchesDashboardCard &&
      matchesFlaggedAbstracts
    );
  });

  // Reset Abstract pagination to Page 1 whenever filters or page size change
  useEffect(() => {
    setAbsPage(1);
  }, [
    recordTypeFilter,
    absSearchQuery,
    absStatusFilter,
    absTrackFilter,
    absTypeFilter,
    absPharmaQuestFilter,
    absInstitutionFilter,
    absAllocationFilter,
    presentationDashboardFilter,
    showFlaggedAbstractsOnly,
    absPageSize,
  ]);

  const absTotalPages = Math.max(1, Math.ceil(filteredAbstracts.length / absPageSize));
  const safeAbsPage = Math.min(absPage, absTotalPages);
  const paginatedAbstracts = useMemo(() => {
    const start = (safeAbsPage - 1) * absPageSize;
    return filteredAbstracts.slice(start, start + absPageSize);
  }, [filteredAbstracts, safeAbsPage, absPageSize]);

  // Selection helpers for Registration & Abstract current page
  const allRegsOnPageSelected =
    paginatedRegistrations.length > 0 &&
    paginatedRegistrations.every((r) => selectedRegIds.has(r.id));
  const someRegsOnPageSelected = paginatedRegistrations.some((r) => selectedRegIds.has(r.id));
  const eligibleSelectedRegCount = useMemo(
    () =>
      registrations.filter((r) => selectedRegIds.has(r.id) && isRegistrationBulkEligible(r)).length,
    [registrations, selectedRegIds]
  );

  const toggleSelectAllRegsOnPage = () => {
    setSelectedRegIds((prev) => {
      const next = new Set(prev);
      if (allRegsOnPageSelected) {
        paginatedRegistrations.forEach((r) => next.delete(r.id));
      } else {
        paginatedRegistrations.forEach((r) => next.add(r.id));
      }
      return next;
    });
  };

  const toggleSelectRegRow = (docId: string) => {
    setSelectedRegIds((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
  };

  const allAbsOnPageSelected =
    paginatedAbstracts.length > 0 && paginatedAbstracts.every((a) => selectedAbsIds.has(a.id));
  const someAbsOnPageSelected = paginatedAbstracts.some((a) => selectedAbsIds.has(a.id));
  const eligibleSelectedAbsCount = useMemo(
    () => abstracts.filter((a) => selectedAbsIds.has(a.id) && isAbstractBulkEligible(a)).length,
    [abstracts, selectedAbsIds]
  );

  const toggleSelectAllAbsOnPage = () => {
    setSelectedAbsIds((prev) => {
      const next = new Set(prev);
      if (allAbsOnPageSelected) {
        paginatedAbstracts.forEach((a) => next.delete(a.id));
      } else {
        paginatedAbstracts.forEach((a) => next.add(a.id));
      }
      return next;
    });
  };

  const toggleSelectAbsRow = (absId: string) => {
    setSelectedAbsIds((prev) => {
      const next = new Set(prev);
      if (next.has(absId)) next.delete(absId);
      else next.add(absId);
      return next;
    });
  };

  // Roster rows used when a registration-inclusive presentation filter is active
  // ('registered', 'not_submitted', or 'pending_all')
  const isRegistrationRosterFilterActive =
    presentationDashboardFilter === 'registered' ||
    presentationDashboardFilter === 'not_submitted' ||
    presentationDashboardFilter === 'pending_all';

  const filteredPresentationRosterRows = useMemo(() => {
    if (!isRegistrationRosterFilterActive) return [];

    let sourceRegs: RegistrationRecord[] = [];
    if (presentationDashboardFilter === 'registered') {
      sourceRegs = presentationMetrics.eligibleRegistrations;
    } else if (presentationDashboardFilter === 'not_submitted') {
      sourceRegs = presentationMetrics.notSubmittedRegistrations;
    } else if (presentationDashboardFilter === 'pending_all') {
      const pendingRegMap = new Map<string, RegistrationRecord>();
      for (const reg of presentationMetrics.notSubmittedRegistrations) {
        const key = normalizeRegKey(reg.registrationId) || normalizeRegKey(reg.id);
        if (key) pendingRegMap.set(key, reg);
      }
      for (const abs of presentationMetrics.awaitingDecisionAbstracts) {
        const linkedReg = presentationMetrics.registrationByAbstractId.get(abs.id);
        if (linkedReg) {
          const key = normalizeRegKey(linkedReg.registrationId) || normalizeRegKey(linkedReg.id);
          if (key) pendingRegMap.set(key, linkedReg);
        }
      }
      sourceRegs = Array.from(pendingRegMap.values());
    }

    const q = absSearchQuery.trim().toLowerCase();

    return sourceRegs
      .map((reg) => {
        const canonicalKey = normalizeRegKey(reg.registrationId) || normalizeRegKey(reg.id);
        const linkedAbs = presentationMetrics.abstractByCanonicalRegKey.get(canonicalKey);
        return { reg, linkedAbs };
      })
      .filter(({ reg, linkedAbs }) => {
        if (absTrackFilter !== 'all') {
          if (!linkedAbs || linkedAbs.trackId !== absTrackFilter) return false;
        }
        if (absStatusFilter !== 'all') {
          if (!linkedAbs || linkedAbs.status !== absStatusFilter) return false;
        }
        if (!q) return true;

        const regIdMatch = (reg.registrationId || reg.id || '').toLowerCase().includes(q);
        const nameMatch =
          (reg.fullName || '').toLowerCase().includes(q) ||
          formatParticipantDisplayName(reg).toLowerCase().includes(q);
        const emailMatch = (reg.email || '').toLowerCase().includes(q);
        const instMatch = (reg.institution || '').toLowerCase().includes(q);
        const absIdMatch = linkedAbs ? linkedAbs.id.toLowerCase().includes(q) : false;
        const absTitleMatch = linkedAbs ? (linkedAbs.title || '').toLowerCase().includes(q) : false;
        return regIdMatch || nameMatch || emailMatch || instMatch || absIdMatch || absTitleMatch;
      });
  }, [
    isRegistrationRosterFilterActive,
    presentationDashboardFilter,
    presentationMetrics,
    absSearchQuery,
    absTrackFilter,
    absStatusFilter,
  ]);

  const activeDashboardFilterLabel: Record<PresentationDashboardFilter, string> = {
    all: 'All Abstracts',
    registered: 'Registered for Presentation',
    submitted: 'Abstracts Submitted',
    pending_all: 'Abstracts Pending (All)',
    not_submitted: 'Pending · Not Submitted',
    awaiting_decision: 'Pending · Awaiting Acceptance Decision',
    accepted: 'Accepted Abstracts',
    rejected: 'Rejected Abstracts',
    oral_allotted: 'Oral Allotted',
    poster_allotted: 'Poster Allotted',
    eposter_allotted: 'E-Poster Allotted',
  };

  // Unified Participant Search Matching
  const unifiedSearchResults = registrations.filter((r) => {
    if (!unifiedSearchQuery.trim()) return false;
    const q = unifiedSearchQuery.toLowerCase();
    const matchesReg =
      (r.registrationId && r.registrationId.toLowerCase().includes(q)) ||
      r.id.toLowerCase().includes(q) ||
      r.fullName.toLowerCase().includes(q) ||
      formatParticipantDisplayName(r).toLowerCase().includes(q) ||
      r.email.toLowerCase().includes(q) ||
      (r.linkedAbstractId && r.linkedAbstractId.toLowerCase().includes(q));

    return matchesReg;
  });

  // Metrics computation
  const totalRegs = visibleRegistrations.length;
  const verifiedRegs = visibleRegistrations.filter((r) => r.paymentStatus === 'Verified').length;
  const pendingRegs = visibleRegistrations.filter((r) => r.paymentStatus === 'Pending Verification').length;
  const underVerifRegs = visibleRegistrations.filter((r) => r.paymentStatus === 'Under Verification').length;
  const rejectedRegs = visibleRegistrations.filter((r) => r.paymentStatus === 'Rejected').length;

  const totalAbs = visibleAbstracts.length;
  const acceptedAbs = visibleAbstracts.filter((a) => a.status === 'Accepted').length;
  const underReviewAbs = visibleAbstracts.filter((a) => a.status === 'Under Review' || a.status === 'Submitted').length;
  const rejectedAbs = visibleAbstracts.filter((a) => a.status === 'Rejected').length;

  const testCount = registrations.filter((r) => r.recordType === 'test').length +
    abstracts.filter((a) => a.recordType === 'test').length;

  // Lookup linked registration for an abstract strictly via Registration ID
  const getLinkedRegistrationForAbstract = (abs: AbstractRecord): RegistrationRecord | undefined => {
    return getLinkedRegistrationForAbstractRecord(abs, registrations);
  };

  // -------------------------------------------------------------------------
  // LOGIN SCREEN
  // -------------------------------------------------------------------------
  if (!isAdminAuth) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-[#0B0F33] via-[#090D2A] to-[#06081E] text-slate-100 flex items-center justify-center p-4 font-['Inter',sans-serif]">
        <div className="max-w-md w-full bg-[#12183F]/90 backdrop-blur-xl rounded-2xl border border-purple-500/20 shadow-2xl p-8 space-y-6 relative overflow-hidden">
          {/* Decorative glow */}
          <div className="absolute -top-20 -right-20 w-48 h-48 bg-purple-600/20 rounded-full blur-3xl pointer-events-none" />
          <div className="absolute -bottom-20 -left-20 w-48 h-48 bg-cyan-600/20 rounded-full blur-3xl pointer-events-none" />

          {/* Top navigation */}
          <div className="flex items-center justify-between border-b border-purple-500/10 pb-4">
            <button
              onClick={onExit}
              className="text-xs text-slate-400 hover:text-white flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Conference Portal</span>
            </button>
            <span className="text-[10px] font-mono uppercase tracking-wider bg-purple-900/60 text-purple-300 px-2 py-0.5 rounded-full border border-purple-500/30">
              Admin Gateway
            </span>
          </div>

          {/* Brand header */}
          <div className="text-center space-y-2">
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-tr from-[#6D3CE2] via-[#8545EB] to-[#9333EA] p-0.5 mx-auto shadow-lg shadow-purple-500/25 flex items-center justify-center">
              <div className="w-full h-full bg-[#0F1438] rounded-2xl flex items-center justify-center">
                <Shield className="w-7 h-7 text-purple-400" />
              </div>
            </div>
            <h1 className="text-xl font-bold text-white tracking-tight font-heading">
              Org. Secretary Login
            </h1>
            <p className="text-xs text-slate-400 max-w-xs mx-auto">
              Registration, Payment Verification & Abstract Management System
            </p>
          </div>

          {!showForgotPassword ? (
            <>
              {loginError && (
                <div className="p-3 bg-red-500/15 border border-red-500/30 text-xs text-red-300 rounded-lg flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                  <span>{loginError}</span>
                </div>
              )}

              {/* Sign-In Form */}
              <form onSubmit={handleOrgSecretaryLogin} className="space-y-4">
                <div className="space-y-1.5 text-left">
                  <label
                    htmlFor="org-secretary-username"
                    className="text-[12px] font-semibold text-slate-300"
                  >
                    Username / Email
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 absolute left-3 top-3 text-slate-400" />
                    <input
                      id="org-secretary-username"
                      type="text"
                      required
                      autoComplete="username"
                      value={usernameOrEmail}
                      onChange={(e) => setUsernameOrEmail(e.target.value)}
                      placeholder="Enter username or email"
                      className="w-full pl-9 pr-3 py-2.5 bg-slate-900/70 border border-slate-700 rounded-lg text-sm text-white placeholder-slate-500 outline-none focus:border-purple-400 focus:ring-1 focus:ring-purple-400 transition-all font-mono"
                    />
                  </div>
                </div>

                <div className="space-y-1.5 text-left">
                  <label
                    htmlFor="org-secretary-password"
                    className="text-[12px] font-semibold text-slate-300"
                  >
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 absolute left-3 top-3 text-slate-400" />
                    <input
                      id="org-secretary-password"
                      type={showLoginPassword ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full pl-9 pr-10 py-2.5 bg-slate-900/70 border border-slate-700 rounded-lg text-sm text-white placeholder-slate-500 outline-none focus:border-purple-400 focus:ring-1 focus:ring-purple-400 transition-all"
                    />
                    <button
                      type="button"
                      onClick={() => setShowLoginPassword((prev) => !prev)}
                      aria-label={showLoginPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-2.5 p-0.5 text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
                    >
                      {showLoginPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                  <div className="flex justify-end pt-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setLoginError(null);
                        setResetFeedback(null);
                        setResetEmailInput(
                          usernameOrEmail.trim()
                            ? resolveOrgSecretaryEmail(usernameOrEmail)
                            : ORG_SECRETARY_EMAIL
                        );
                        setShowForgotPassword(true);
                      }}
                      className="text-xs font-medium text-purple-300 hover:text-cyan-300 transition-colors cursor-pointer"
                    >
                      Forgot Password?
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isLoggingIn}
                  className="w-full py-2.5 bg-gradient-to-r from-[#6D3CE2] via-[#8545EB] to-[#9333EA] hover:opacity-95 text-white text-xs font-bold uppercase tracking-wider rounded-lg shadow-md shadow-purple-500/20 cursor-pointer transition-all hover:scale-[1.01] active:scale-[0.99] disabled:opacity-50"
                >
                  {isLoggingIn ? 'Authenticating...' : 'Sign In to Org. Secretary Dashboard'}
                </button>
              </form>
            </>
          ) : (
            <>
              {/* Forgot Password Panel */}
              <div className="space-y-4">
                <div className="text-left space-y-1">
                  <h2 className="text-sm font-bold text-white font-heading">
                    Reset Org. Secretary Password
                  </h2>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    A secure, time-limited password reset link will be sent to the registered Org. Secretary email address.
                  </p>
                </div>

                {resetFeedback && (
                  <div
                    className={`p-3 border text-xs rounded-lg flex items-start gap-2 ${
                      resetFeedback.type === 'success'
                        ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-200'
                        : 'bg-red-500/15 border-red-500/30 text-red-300'
                    }`}
                  >
                    {resetFeedback.type === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                    )}
                    <span>{resetFeedback.text}</span>
                  </div>
                )}

                <form onSubmit={handleForgotPasswordSubmit} className="space-y-4">
                  <div className="space-y-1.5 text-left">
                    <label
                      htmlFor="org-secretary-reset-email"
                      className="text-[12px] font-semibold text-slate-300"
                    >
                      Registered Username / Email
                    </label>
                    <div className="relative">
                      <Mail className="w-4 h-4 absolute left-3 top-3 text-slate-400" />
                      <input
                        id="org-secretary-reset-email"
                        type="text"
                        required
                        autoComplete="username"
                        value={resetEmailInput}
                        onChange={(e) => setResetEmailInput(e.target.value)}
                        placeholder={ORG_SECRETARY_EMAIL}
                        className="w-full pl-9 pr-3 py-2.5 bg-slate-900/70 border border-slate-700 rounded-lg text-sm text-white placeholder-slate-500 outline-none focus:border-purple-400 focus:ring-1 focus:ring-purple-400 transition-all font-mono"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={isSendingReset}
                    className="w-full py-2.5 bg-gradient-to-r from-[#6D3CE2] via-[#8545EB] to-[#9333EA] hover:opacity-95 text-white text-xs font-bold uppercase tracking-wider rounded-lg shadow-md shadow-purple-500/20 cursor-pointer transition-all hover:scale-[1.01] active:scale-[0.99] disabled:opacity-50"
                  >
                    {isSendingReset ? 'Sending Reset Link...' : 'Send Password Reset Email'}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setShowForgotPassword(false);
                      setResetFeedback(null);
                    }}
                    className="w-full py-2 text-xs font-semibold text-slate-300 hover:text-white flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Back to Sign In</span>
                  </button>
                </form>
              </div>
            </>
          )}

          <div className="pt-3 text-center text-[11px] text-slate-500 border-t border-slate-800">
            SRM College of Pharmacy, SRMIST · Conference 2027
          </div>
        </div>
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // DASHBOARD MAIN VIEW
  // -------------------------------------------------------------------------
  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-800 font-['Inter',sans-serif] flex flex-col">
      {/* Top Header Bar */}
      <header className="bg-[#0B112C] text-white border-b border-[#1E2954] sticky top-0 z-30 shadow-md">
        <div className="max-w-[1680px] mx-auto px-4 sm:px-5 lg:px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button
              onClick={onExit}
              className="p-1.5 rounded-lg bg-slate-800/70 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors cursor-pointer"
              title="Return to Public Site"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="h-6 w-px bg-slate-700/60" />
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-[#6D3CE2] to-[#9333EA] flex items-center justify-center text-white shadow-xs">
                <Shield className="w-4 h-4" />
              </div>
              <div>
                <h1 className="text-xs sm:text-sm font-bold text-white tracking-tight leading-none">
                  Org. Secretary Dashboard
                </h1>
                <span className="text-[10px] text-cyan-300 tracking-wide font-mono">
                  SRM College of Pharmacy · AICONDD 2027
                </span>
              </div>
            </div>
          </div>

          {/* Right Status & Controls */}
          <div className="flex items-center gap-3 sm:gap-4">
            <div className="text-right hidden sm:block">
              <div className="text-[12px] font-bold text-white leading-tight">
                Dr. N. Damodharan
              </div>
              <div className="text-[10px] text-slate-400 font-mono">
                {user?.email || 'org.secy.cp@srmist.edu.in'}
              </div>
            </div>

            <button
              onClick={handleLogout}
              className="px-3 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-300 border border-red-500/30 text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors"
              title="Sign Out"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Logout</span>
            </button>
          </div>
        </div>
      </header>

      {/* Global Success Notification Strip */}
      {actionSuccessMsg && (
        <div className="bg-emerald-600 text-white px-4 py-2 text-xs flex items-center justify-between shadow-xs">
          <div className="flex items-center gap-2 max-w-[1680px] mx-auto w-full">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span className="font-medium">{actionSuccessMsg}</span>
            <button
              onClick={() => setActionSuccessMsg(null)}
              className="ml-auto text-white/80 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Main Dashboard Layout: Sidebar + Content */}
      <div className="max-w-[1680px] mx-auto px-4 sm:px-5 lg:px-6 py-5 w-full flex-1 flex flex-col md:flex-row gap-5">
        {/* Left Sidebar Navigation (Modules) */}
        <aside className="w-full md:w-56 lg:w-60 shrink-0 space-y-2">
          <div className="bg-white rounded-xl border border-slate-200 p-2 shadow-2xs space-y-1">
            {[
              { id: 'overview', label: 'Dashboard Overview', icon: LayoutDashboard },
              { id: 'registrations', label: 'Registration Management', icon: Users, badge: pendingRegs > 0 ? `${pendingRegs} pending` : null },
              { id: 'abstracts', label: 'Abstract Management', icon: FileText, badge: underReviewAbs > 0 ? `${underReviewAbs}` : null },
              { id: 'search', label: 'Participant Search', icon: Search },
              { id: 'reports', label: 'Reports & Excel Export', icon: FileSpreadsheet },
              { id: 'backup', label: 'Database Backup & Recovery', icon: Database },
              { id: 'settings', label: 'Account Settings', icon: Settings },
            ].map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id as DashboardTab)}
                  className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    isActive
                      ? 'bg-purple-600 text-white shadow-xs'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <Icon className={`w-4 h-4 ${isActive ? 'text-white' : 'text-purple-600'}`} />
                    <span>{tab.label}</span>
                  </div>
                  {tab.badge && (
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded-full font-bold uppercase ${
                        isActive
                          ? 'bg-white/20 text-white'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}

            <div className="pt-2 border-t border-slate-100">
              <button
                onClick={handleLogout}
                className="w-full flex items-center gap-2.5 px-3.5 py-2.5 rounded-lg text-xs font-semibold text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
              >
                <LogOut className="w-4 h-4 text-red-600" />
                <span>Logout</span>
              </button>
            </div>
          </div>
        </aside>

        {/* Content Area */}
        <main className="flex-1 min-w-0">
          {/* ================================================================= */}
          {/* MODULE 1: DASHBOARD OVERVIEW */}
          {/* ================================================================= */}
          {activeTab === 'overview' && (
            <div className="space-y-6 animate-in fade-in duration-150">
              {/* Header */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h2 className="text-lg font-bold text-slate-900 font-heading">
                    Executive Dashboard Overview
                  </h2>
                  <p className="text-xs text-slate-500">
                    Live registration, verification, and abstract submission tracking.
                  </p>
                </div>

                <button
                  onClick={() => exportMasterParticipantsToExcel(registrations, abstracts)}
                  className="px-3 py-1.5 rounded-lg bg-[#0B112C] hover:bg-slate-800 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shadow-xs self-start sm:self-auto"
                >
                  <Download className="w-3.5 h-3.5 text-cyan-300" />
                  <span>Download Master Excel</span>
                </button>
              </div>

              {/* Registration Stats Grid */}
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">
                  Registration & Payment Metrics
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                  <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs">
                    <div className="text-[11px] font-semibold text-slate-500">Total Delegates</div>
                    <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-slate-900 mt-1">{totalRegs}</div>
                    <div className="text-[10px] text-slate-400 mt-0.5">Submitted registrations</div>
                  </div>

                  <div className="bg-emerald-50/60 p-4 rounded-xl border border-emerald-200 shadow-2xs">
                    <div className="text-[11px] font-semibold text-emerald-800">Payment Verified</div>
                    <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-emerald-900 mt-1">{verifiedRegs}</div>
                    <div className="text-[10px] text-emerald-700 mt-0.5">Approved &amp; UTR confirmed</div>
                  </div>

                  <div className="bg-amber-50/60 p-4 rounded-xl border border-amber-200 shadow-2xs">
                    <div className="text-[11px] font-semibold text-amber-800">Pending Verification</div>
                    <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-amber-900 mt-1">{pendingRegs}</div>
                    <div className="text-[10px] text-amber-700 mt-0.5">Awaiting fee approval</div>
                  </div>

                  <div className="bg-red-50/60 p-4 rounded-xl border border-red-200 shadow-2xs">
                    <div className="text-[11px] font-semibold text-red-800">Rejected Payments</div>
                    <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-red-900 mt-1">{rejectedRegs}</div>
                    <div className="text-[10px] text-red-700 mt-0.5">Requires UTR correction</div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setRegSearchQuery('');
                      setRegStatusFilter('all');
                      setRegCategoryFilter('all');
                      setRegInstitutionFilter('all');
                      setRegParticipationModeFilter('all');
                      setRegFoodPreferenceFilter('all');
                      setRegDuplicateFilter('all');
                      setRegPharmaQuestFilter('pharmaquest');
                      setActiveTab('registrations');
                    }}
                    className="col-span-2 sm:col-span-1 bg-gradient-to-br from-purple-50/90 via-white to-indigo-50/80 p-4 rounded-xl border border-purple-200/90 hover:border-purple-400 shadow-2xs text-left transition-all cursor-pointer group"
                    title="Click to inspect all PharmaQuest 2027 registrations"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[11px] font-semibold text-purple-800">
                        PharmaQuest Registrations
                      </span>
                      <Trophy className="w-3.5 h-3.5 text-purple-600 shrink-0 group-hover:scale-110 transition-transform" />
                    </div>
                    <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-purple-950 mt-1">
                      {pharmaQuestStats.totalPharmaQuest}
                    </div>
                    <div className="text-[10px] text-purple-700 mt-0.5">
                      {pharmaQuestStats.verifiedPharmaQuest} verified · {pharmaQuestStats.pendingPharmaQuest} pending
                    </div>
                  </button>
                </div>
              </div>

              {/* Abstract Stats Grid */}
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">
                  Scientific Abstract Metrics
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs">
                    <div className="text-[11px] font-semibold text-slate-500">Total Abstracts</div>
                    <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-purple-900 mt-1">{totalAbs}</div>
                    <div className="text-[10px] text-slate-400 mt-0.5">AICONDD-ABS-xxx</div>
                  </div>

                  <div className="bg-purple-50/60 p-4 rounded-xl border border-purple-200 shadow-2xs">
                    <div className="text-[11px] font-semibold text-purple-800">Accepted Papers</div>
                    <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-purple-900 mt-1">{acceptedAbs}</div>
                    <div className="text-[10px] text-purple-700 mt-0.5">Letters downloadable</div>
                  </div>

                  <div className="bg-blue-50/60 p-4 rounded-xl border border-blue-200 shadow-2xs">
                    <div className="text-[11px] font-semibold text-blue-800">Under Review</div>
                    <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-blue-900 mt-1">{underReviewAbs}</div>
                    <div className="text-[10px] text-blue-700 mt-0.5">Assigned to track chairs</div>
                  </div>

                  <div className="bg-slate-100 p-4 rounded-xl border border-slate-200 shadow-2xs">
                    <div className="text-[11px] font-semibold text-slate-700">Test Records</div>
                    <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-slate-800 mt-1">{testCount}</div>
                    <div className="text-[10px] text-slate-500 mt-0.5">Flagged for clean removal</div>
                  </div>
                </div>
              </div>

              {/* Automated Email Delivery Status */}
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3 flex items-center gap-1.5">
                  <Mail className="w-3.5 h-3.5 text-purple-600" />
                  <span>Automated Email Delivery Status</span>
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {(
                    [
                      'registration_received',
                      'registration_confirmation',
                      'abstract_confirmation',
                      'abstract_acceptance',
                    ] as EmailEventType[]
                  ).map((evType) => {
                    const stat = emailDeliverySummary.counts[evType];
                    return (
                      <div key={evType} className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs space-y-1.5">
                        <div className="text-[11px] font-semibold text-slate-600">
                          {EMAIL_EVENT_LABELS[evType]}
                        </div>
                        <div className="flex items-baseline justify-between">
                          <span className="text-2xl font-bold font-mono tabular-nums text-emerald-700">
                            {stat.sent}
                          </span>
                          <span className="text-[10px] font-semibold uppercase text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">
                            Sent
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] pt-0.5">
                          <span
                            className={
                              stat.alreadySent > 0
                                ? 'text-sky-700 font-bold'
                                : 'text-slate-400'
                            }
                          >
                            Already Sent: {stat.alreadySent}
                          </span>
                          <span className="text-slate-300">·</span>
                          <span className={stat.failed > 0 ? 'text-red-600 font-bold' : 'text-slate-400'}>
                            Failed: {stat.failed}
                          </span>
                          <span className="text-slate-300">·</span>
                          <span
                            className={
                              stat.duplicateSuppressed > 0
                                ? 'text-orange-600 font-bold'
                                : 'text-slate-400'
                            }
                          >
                            Suppressed: {stat.duplicateSuppressed}
                          </span>
                          <span className="text-slate-300">·</span>
                          <span className={stat.pending > 0 ? 'text-amber-600 font-bold' : 'text-slate-400'}>
                            Pending: {stat.pending}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {emailDeliverySummary.failedLogs.length > 0 && (
                  <div className="mt-3 bg-red-50/70 border border-red-200 rounded-xl p-4 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-bold text-red-900">
                        <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                        <span>
                          {emailDeliverySummary.failedLogs.length} Failed Email Notification
                          {emailDeliverySummary.failedLogs.length === 1 ? '' : 's'} Requiring Review or Retry
                        </span>
                      </div>
                    </div>
                    <div className="space-y-2 max-h-56 overflow-y-auto">
                      {emailDeliverySummary.failedLogs.map((log) => {
                        const logSt = normalizeLogStatus(log);
                        return (
                          <div
                            key={log.eventId || log.id}
                            className="bg-white rounded-lg border border-red-200/80 p-2.5 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-bold text-slate-900">
                                  {EMAIL_EVENT_LABELS[log.type] || log.type}
                                </span>
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                                    logSt === 'Duplicate Suppressed'
                                      ? 'bg-orange-100 text-orange-800'
                                      : 'bg-red-100 text-red-800'
                                  }`}
                                >
                                  {logSt}
                                </span>
                                <span className="font-mono text-[11px] text-purple-700 bg-purple-50 px-1.5 py-0.5 rounded">
                                  {log.referenceId}
                                </span>
                                <span className="text-slate-500 text-[11px] truncate">{log.recipient}</span>
                              </div>
                              <div className="text-[11px] text-red-700 truncate" title={log.error || ''}>
                                {log.error || 'Delivery error'} (Attempts: {log.attemptCount || 1})
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={retryingEmailEventId === (log.eventId || log.id)}
                              onClick={() =>
                                handleRetryOrSendEmail({
                                  eventId: log.eventId || log.id,
                                  eventType: log.type,
                                })
                              }
                              className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-50"
                            >
                              <RefreshCw
                                className={`w-3 h-3 ${
                                  retryingEmailEventId === (log.eventId || log.id) ? 'animate-spin' : ''
                                }`}
                              />
                              <span>
                                {retryingEmailEventId === (log.eventId || log.id) ? 'Retrying...' : 'Retry Email'}
                              </span>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Action shortcut banner */}
              <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-2xs flex flex-col sm:flex-row items-center justify-between gap-4">
                <div className="space-y-1">
                  <h4 className="text-sm font-bold text-slate-900">
                    Pending Action: {pendingRegs} Registrations awaiting payment verification
                  </h4>
                  <p className="text-xs text-slate-500">
                    Review participant UTR references and payment proofs to verify payments and approve registrations. Participants receive their Registration ID immediately upon registration and may submit abstracts independently.
                  </p>
                </div>
                <button
                  onClick={() => {
                    setRegStatusFilter('Pending Verification');
                    setActiveTab('registrations');
                  }}
                  className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold cursor-pointer shrink-0 shadow-xs"
                >
                  Process Verifications
                </button>
              </div>
            </div>
          )}

          {/* ================================================================= */}
          {/* MODULE 2: REGISTRATION MANAGEMENT */}
          {/* ================================================================= */}
          {activeTab === 'registrations' && (
            <div className="space-y-4 animate-in fade-in duration-150">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold text-slate-900 font-heading">
                    Registration Management
                  </h2>
                  <p className="text-xs text-slate-500">
                    Verify participant UTR payments, inspect payment proofs, or manage registration records.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() =>
                      exportRegistrationsToExcel(
                        filteredRegistrations,
                        regInstitutionFilter === 'internal'
                          ? 'AICONDD_Internal_Registrations_2027.xlsx'
                          : regInstitutionFilter === 'external'
                          ? 'AICONDD_External_Registrations_2027.xlsx'
                          : 'AICONDD_Registrations_2027.xlsx'
                      )
                    }
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shadow-xs"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>
                      {regInstitutionFilter === 'all'
                        ? 'Export Registrations (.xlsx)'
                        : `Export ${regInstitutionFilter === 'internal' ? 'Internal' : 'External'} (.xlsx)`}
                    </span>
                  </button>
                  {regInstitutionFilter !== 'all' && (
                    <button
                      onClick={() =>
                        exportRegistrationsToExcel(
                          visibleRegistrations,
                          'AICONDD_All_Registrations_2027.xlsx'
                        )
                      }
                      className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs font-semibold flex items-center gap-1 cursor-pointer shadow-2xs"
                    >
                      <Download className="w-3.5 h-3.5 text-emerald-600" />
                      <span>All (.xlsx)</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Institution Classification Summary Cards & Segmented Filter */}
              <div className="bg-white/80 backdrop-blur-md p-3.5 rounded-2xl border border-slate-200/90 shadow-xs space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div>
                    <div className="text-xs font-bold text-slate-800">
                      Institution Classification Overview
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Counts include all registered delegates and presenters.
                      {regInstitutionStats.unclassifiedRegistrations > 0 && (
                        <span className="ml-1.5 text-amber-700 font-semibold">
                          · {regInstitutionStats.unclassifiedRegistrations} legacy record(s) unclassified
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Segmented Institution Filter */}
                  <div
                    role="group"
                    aria-label="Filter registrations by institution category"
                    className="inline-flex items-center bg-slate-100/90 p-1 rounded-xl border border-slate-200/90 text-[11px] font-semibold self-start sm:self-auto"
                  >
                    {(
                      [
                        { id: 'all', label: 'All Registrations' },
                        { id: 'internal', label: 'Internal' },
                        { id: 'external', label: 'External' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={regInstitutionFilter === opt.id}
                        onClick={() => setRegInstitutionFilter(opt.id)}
                        className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                          regInstitutionFilter === opt.id
                            ? 'bg-white text-purple-900 shadow-xs border border-slate-200/80'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setRegInstitutionFilter('all')}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between bg-gradient-to-br from-slate-50/90 via-white/90 to-indigo-50/70 ${
                      regInstitutionFilter === 'all'
                        ? 'border-indigo-500 ring-2 ring-indigo-500/20 shadow-xs'
                        : 'border-slate-200/90 hover:border-indigo-300'
                    }`}
                  >
                    <div>
                      <div className="text-[11px] font-semibold text-slate-600">
                        Total Registrations
                      </div>
                      <div className="text-2xl font-extrabold text-slate-900 font-heading tabular-nums mt-0.5">
                        {regInstitutionStats.totalRegistrations}
                      </div>
                    </div>
                    <div className="w-8 h-8 rounded-lg bg-indigo-100/80 text-indigo-700 flex items-center justify-center">
                      <Users className="w-4 h-4" />
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setRegInstitutionFilter((prev) => (prev === 'internal' ? 'all' : 'internal'))
                    }
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between bg-gradient-to-br from-purple-50/90 via-white/90 to-violet-50/70 ${
                      regInstitutionFilter === 'internal'
                        ? 'border-purple-500 ring-2 ring-purple-500/20 shadow-xs'
                        : 'border-purple-200/80 hover:border-purple-300'
                    }`}
                  >
                    <div>
                      <div className="text-[11px] font-semibold text-slate-600">
                        Internal Registrations
                      </div>
                      <div className="text-2xl font-extrabold text-purple-950 font-heading tabular-nums mt-0.5">
                        {regInstitutionStats.internalRegistrations}
                      </div>
                    </div>
                    <span className="text-[10px] font-semibold text-purple-700 bg-purple-100/80 px-2 py-0.5 rounded-md">
                      SRMIST
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setRegInstitutionFilter((prev) => (prev === 'external' ? 'all' : 'external'))
                    }
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between bg-gradient-to-br from-cyan-50/90 via-white/90 to-sky-50/70 ${
                      regInstitutionFilter === 'external'
                        ? 'border-cyan-500 ring-2 ring-cyan-500/20 shadow-xs'
                        : 'border-cyan-200/80 hover:border-cyan-300'
                    }`}
                  >
                    <div>
                      <div className="text-[11px] font-semibold text-slate-600">
                        External Registrations
                      </div>
                      <div className="text-2xl font-extrabold text-cyan-950 font-heading tabular-nums mt-0.5">
                        {regInstitutionStats.externalRegistrations}
                      </div>
                    </div>
                    <span className="text-[10px] font-semibold text-cyan-700 bg-cyan-100/80 px-2 py-0.5 rounded-md">
                      Other Inst.
                    </span>
                  </button>
                </div>
              </div>

              {/* Food Preference Summary (Offline Catering Headcounts Only) */}
              <div className="bg-white/80 backdrop-blur-md p-3.5 rounded-2xl border border-slate-200/90 shadow-xs space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200/80 flex items-center justify-center shrink-0">
                      <Utensils className="w-3.5 h-3.5" />
                    </div>
                    <div>
                      <div className="text-xs font-bold text-slate-800">
                        Food Preference Summary
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Offline registrations only ({foodPreferenceStats.totalOffline} Offline total; Online excluded)
                      </div>
                    </div>
                  </div>

                  {regFoodPreferenceFilter !== 'all' && (
                    <button
                      type="button"
                      onClick={() => setRegFoodPreferenceFilter('all')}
                      className="text-[11px] font-semibold text-purple-700 hover:text-purple-900 bg-purple-50 hover:bg-purple-100 border border-purple-200 px-2.5 py-1 rounded-lg cursor-pointer self-start sm:self-auto"
                    >
                      Show All ({visibleRegistrations.length})
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      setRegFoodPreferenceFilter((prev) =>
                        prev === 'vegetarian' ? 'all' : 'vegetarian'
                      )
                    }
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between bg-gradient-to-br from-emerald-50/90 via-white/90 to-green-50/70 ${
                      regFoodPreferenceFilter === 'vegetarian'
                        ? 'border-emerald-500 ring-2 ring-emerald-500/20 shadow-xs'
                        : 'border-emerald-200/80 hover:border-emerald-300'
                    }`}
                  >
                    <div>
                      <div className="text-[11px] font-semibold text-emerald-900">
                        Vegetarian
                      </div>
                      <div className="text-2xl font-extrabold text-emerald-950 font-heading tabular-nums mt-0.5">
                        {foodPreferenceStats.vegetarian}
                      </div>
                    </div>
                    <span className="text-[10px] font-semibold text-emerald-800 bg-emerald-100/90 px-2 py-0.5 rounded-md">
                      Veg · Offline
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setRegFoodPreferenceFilter((prev) =>
                        prev === 'non-vegetarian' ? 'all' : 'non-vegetarian'
                      )
                    }
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between bg-gradient-to-br from-rose-50/90 via-white/90 to-orange-50/60 ${
                      regFoodPreferenceFilter === 'non-vegetarian'
                        ? 'border-rose-500 ring-2 ring-rose-500/20 shadow-xs'
                        : 'border-rose-200/80 hover:border-rose-300'
                    }`}
                  >
                    <div>
                      <div className="text-[11px] font-semibold text-rose-900">
                        Non-Vegetarian
                      </div>
                      <div className="text-2xl font-extrabold text-rose-950 font-heading tabular-nums mt-0.5">
                        {foodPreferenceStats.nonVegetarian}
                      </div>
                    </div>
                    <span className="text-[10px] font-semibold text-rose-800 bg-rose-100/90 px-2 py-0.5 rounded-md">
                      Non-Veg · Offline
                    </span>
                  </button>

                  <div className="p-3 rounded-xl border border-slate-200/90 bg-gradient-to-br from-slate-50/90 via-white/90 to-amber-50/50 flex items-center justify-between">
                    <div>
                      <div className="text-[11px] font-semibold text-slate-700">
                        Not Specified
                      </div>
                      <div className="text-2xl font-extrabold text-slate-900 font-heading tabular-nums mt-0.5">
                        {foodPreferenceStats.notSpecified}
                      </div>
                    </div>
                    <span className="text-[10px] font-semibold text-amber-800 bg-amber-100/80 px-2 py-0.5 rounded-md">
                      Missing · Offline
                    </span>
                  </div>
                </div>
              </div>

              {/* Comprehensive Registration Data Integrity & Duplicate Audit Panel (scans ALL Firestore registrations) */}
              {fullDuplicateAudit.totalRegistrationIssues > 0 && (
                <div className="bg-red-50/85 border border-red-200 rounded-xl p-4 shadow-2xs space-y-3">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
                    <div className="flex items-start gap-2.5">
                      <div className="w-8 h-8 rounded-lg bg-red-100 text-red-700 flex items-center justify-center shrink-0 mt-0.5">
                        <AlertTriangle className="w-4 h-4" />
                      </div>
                      <div>
                        <h3 className="text-xs sm:text-sm font-bold text-red-950">
                          Registration Data Integrity Alerts ({fullDuplicateAudit.totalRegistrationIssues} Group{fullDuplicateAudit.totalRegistrationIssues === 1 ? '' : 's'} · {fullDuplicateAudit.flaggedRegistrationDocIds.size} Registration{fullDuplicateAudit.flaggedRegistrationDocIds.size === 1 ? '' : 's'} Flagged)
                        </h3>
                        <p className="text-[11px] text-red-900/85 mt-0.5 leading-relaxed">
                          Existing records are preserved intact and never auto-deleted. Duplicate Registration IDs cannot be approved; compare flagged records side-by-side before taking audited action.
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setRegDuplicateFilter((prev) =>
                            prev === 'any_flagged' ? 'all' : 'any_flagged'
                          )
                        }
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer border ${
                          regDuplicateFilter === 'any_flagged'
                            ? 'bg-red-700 text-white border-red-800'
                            : 'bg-white text-red-700 border-red-300 hover:bg-red-100/70'
                        }`}
                      >
                        All Flagged ({fullDuplicateAudit.flaggedRegistrationDocIds.size})
                      </button>
                      {fullDuplicateAudit.duplicateUtrGroups.length > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setRegDuplicateFilter((prev) =>
                              prev === 'duplicate_utr' ? 'all' : 'duplicate_utr'
                            )
                          }
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer border ${
                            regDuplicateFilter === 'duplicate_utr'
                              ? 'bg-red-700 text-white border-red-800'
                              : 'bg-white text-red-700 border-red-300 hover:bg-red-100/70'
                          }`}
                        >
                          Repeated UTR ({fullDuplicateAudit.duplicateUtrGroups.length})
                        </button>
                      )}
                      {(fullDuplicateAudit.duplicateRegistrationIdGroups.length > 0 ||
                        fullDuplicateAudit.duplicateEmailGroups.length > 0 ||
                        fullDuplicateAudit.duplicateMobileGroups.length > 0) && (
                        <button
                          type="button"
                          onClick={() =>
                            setRegDuplicateFilter((prev) =>
                              prev === 'duplicate_contact' ? 'all' : 'duplicate_contact'
                            )
                          }
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer border ${
                            regDuplicateFilter === 'duplicate_contact'
                              ? 'bg-red-700 text-white border-red-800'
                              : 'bg-white text-red-700 border-red-300 hover:bg-red-100/70'
                          }`}
                        >
                          ID / Email / Mobile (
                          {fullDuplicateAudit.duplicateRegistrationIdGroups.length +
                            fullDuplicateAudit.duplicateEmailGroups.length +
                            fullDuplicateAudit.duplicateMobileGroups.length}
                          )
                        </button>
                      )}
                      {fullDuplicateAudit.similarNameGroups.length > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setRegDuplicateFilter((prev) =>
                              prev === 'similar_name' ? 'all' : 'similar_name'
                            )
                          }
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer border ${
                            regDuplicateFilter === 'similar_name'
                              ? 'bg-amber-700 text-white border-amber-800'
                              : 'bg-white text-amber-800 border-amber-300 hover:bg-amber-100/70'
                          }`}
                        >
                          Similar Names ({fullDuplicateAudit.similarNameGroups.length})
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Quick metric breakdown */}
                  <div className="flex flex-wrap gap-2 text-[10.5px] font-semibold">
                    <span className="px-2 py-0.5 rounded bg-white border border-red-200 text-red-800">
                      Duplicate Reg IDs: {fullDuplicateAudit.duplicateRegistrationIdGroups.length}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-white border border-red-200 text-red-800">
                      Duplicate Emails: {fullDuplicateAudit.duplicateEmailGroups.length}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-white border border-red-200 text-red-800">
                      Duplicate Mobiles: {fullDuplicateAudit.duplicateMobileGroups.length}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-white border border-red-200 text-red-800">
                      Repeated UTRs: {fullDuplicateAudit.duplicateUtrGroups.length}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-white border border-amber-200 text-amber-900">
                      Similar / Same Names: {fullDuplicateAudit.similarNameGroups.length}
                    </span>
                  </div>

                  {/* Clickable groups with Side-by-Side Comparison */}
                  <div className="flex flex-wrap gap-2 pt-0.5">
                    {fullDuplicateAudit.allRegistrationGroups.map((group) => (
                      <div
                        key={group.groupId}
                        className={`text-[11px] bg-white rounded-lg px-2.5 py-1.5 flex flex-wrap items-center gap-2 border ${
                          group.severity === 'critical'
                            ? 'border-red-200/90'
                            : 'border-amber-200/90'
                        }`}
                      >
                        <span
                          className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded ${
                            group.severity === 'critical'
                              ? 'bg-red-100 text-red-800'
                              : 'bg-amber-100 text-amber-900'
                          }`}
                        >
                          {group.label}
                        </span>
                        <span className="font-mono text-slate-700">
                          {group.records.map((r) => r.registrationId || r.id).join(', ')}
                        </span>
                        <button
                          type="button"
                          onClick={() => setComparisonTarget({ kind: 'registration', group })}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-900 hover:bg-slate-800 text-white text-[10px] font-bold cursor-pointer"
                        >
                          <Columns className="w-3 h-3" />
                          <span>Compare</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Filter and Search Bar */}
              <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-2xs flex flex-col lg:flex-row flex-wrap items-stretch lg:items-center gap-2">
                <div className="relative flex-1 min-w-[210px]">
                  <Search className="w-4 h-4 absolute left-3 top-2 text-slate-400" />
                  <input
                    type="text"
                    value={regSearchQuery}
                    onChange={(e) => setRegSearchQuery(e.target.value)}
                    placeholder="Search by Registration ID, Name, Email, UTR, or College..."
                    className="w-full text-xs pl-9 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-purple-500"
                  />
                </div>

                <select
                  aria-label="Filter by Payment Status"
                  value={regStatusFilter}
                  onChange={(e) => setRegStatusFilter(e.target.value)}
                  className="text-xs px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-purple-500"
                >
                  <option value="all">All Payment Statuses</option>
                  <option value="Pending Verification">Pending Verification</option>
                  <option value="Under Verification">Under Verification</option>
                  <option value="Verified">Verified</option>
                  <option value="Rejected">Rejected</option>
                </select>

                <select
                  aria-label="Filter by Participant Category"
                  value={regCategoryFilter}
                  onChange={(e) => setRegCategoryFilter(e.target.value)}
                  className="text-xs px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-purple-500"
                >
                  <option value="all">All Categories</option>
                  <option value="Student / Scholar">Student / Scholar</option>
                  <option value="Faculty">Faculty</option>
                  <option value="Industry Professional">Industry Professional</option>
                  <option value="Researcher">Researcher</option>
                  <option value="International">International</option>
                  <option value="Others">Others</option>
                </select>

                <select
                  aria-label="Filter by Participation Mode"
                  value={regParticipationModeFilter}
                  onChange={(e) =>
                    setRegParticipationModeFilter(e.target.value as ParticipationModeFilterValue)
                  }
                  className="text-xs px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-purple-500"
                >
                  <option value="all">All Modes</option>
                  <option value="offline">Offline</option>
                  <option value="online">Online / Virtual</option>
                </select>

                <select
                  aria-label="Filter by Food Preference"
                  value={regFoodPreferenceFilter}
                  onChange={(e) =>
                    setRegFoodPreferenceFilter(e.target.value as FoodPreferenceFilterValue)
                  }
                  className="text-xs px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-purple-500 font-medium text-slate-700"
                >
                  <option value="all">Food Preference: All</option>
                  <option value="vegetarian">Vegetarian</option>
                  <option value="non-vegetarian">Non-Vegetarian</option>
                </select>

                <div
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border transition-colors ${
                    regPharmaQuestFilter === 'pharmaquest'
                      ? 'bg-purple-50 border-purple-400 ring-1 ring-purple-400/30'
                      : 'bg-purple-50/50 border-purple-200 hover:border-purple-300'
                  }`}
                >
                  <Trophy className="w-3.5 h-3.5 text-purple-600 shrink-0" />
                  <select
                    aria-label="Filter by PharmaQuest Registration"
                    value={regPharmaQuestFilter}
                    onChange={(e) =>
                      setRegPharmaQuestFilter(e.target.value as PharmaQuestFilterValue)
                    }
                    className="text-xs bg-transparent text-purple-900 font-semibold outline-none cursor-pointer pr-1"
                  >
                    <option value="all">All Registrations</option>
                    <option value="pharmaquest">
                      PharmaQuest ({pharmaQuestStats.totalPharmaQuest})
                    </option>
                  </select>
                </div>

                {(regSearchQuery ||
                  regStatusFilter !== 'all' ||
                  regCategoryFilter !== 'all' ||
                  regInstitutionFilter !== 'all' ||
                  regParticipationModeFilter !== 'all' ||
                  regFoodPreferenceFilter !== 'all' ||
                  regPharmaQuestFilter !== 'all' ||
                  regDuplicateFilter !== 'all') && (
                  <button
                    type="button"
                    onClick={() => {
                      setRegSearchQuery('');
                      setRegStatusFilter('all');
                      setRegCategoryFilter('all');
                      setRegInstitutionFilter('all');
                      setRegParticipationModeFilter('all');
                      setRegFoodPreferenceFilter('all');
                      setRegPharmaQuestFilter('all');
                      setRegDuplicateFilter('all');
                    }}
                    className="px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer inline-flex items-center justify-center gap-1"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset</span>
                  </button>
                )}
              </div>

              {/* Registrations Table Card: Bulk Bar + Single Scroll Container (Sticky Header & Approval Col) + Pagination */}
              <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
                <TableBulkActionBar
                  totalFilteredCount={filteredRegistrations.length}
                  pageItemCount={paginatedRegistrations.length}
                  allOnPageSelected={allRegsOnPageSelected}
                  someOnPageSelected={someRegsOnPageSelected}
                  selectedCount={selectedRegIds.size}
                  eligibleSelectedCount={eligibleSelectedRegCount}
                  onToggleSelectAllPage={toggleSelectAllRegsOnPage}
                  onClearSelection={() => setSelectedRegIds(new Set())}
                  onBulkApprove={() => openBulkRegistrationConfirm('approve')}
                  onBulkReject={() => openBulkRegistrationConfirm('reject')}
                  pageSize={regPageSize}
                  onPageSizeChange={setRegPageSize}
                  disabled={processingAction || bulkProcessing}
                  itemNoun="registrations"
                />

                <div className="overflow-x-auto overflow-y-auto max-h-[68vh] relative">
                  <table className="w-full text-left text-xs border-separate border-spacing-0">
                    <thead className="text-slate-600 uppercase font-bold text-[10px] tracking-wider whitespace-nowrap">
                      <tr>
                        <th className="sticky top-0 z-20 bg-slate-50 border-b border-slate-200 px-2.5 py-2.5 w-10 text-center">
                          <input
                            type="checkbox"
                            checked={paginatedRegistrations.length > 0 && allRegsOnPageSelected}
                            ref={(el) => {
                              if (el) el.indeterminate = !allRegsOnPageSelected && someRegsOnPageSelected;
                            }}
                            onChange={toggleSelectAllRegsOnPage}
                            disabled={paginatedRegistrations.length === 0 || processingAction || bulkProcessing}
                            aria-label="Select all registrations on current page"
                            className="w-3.5 h-3.5 rounded border-slate-300 text-purple-600 focus:ring-purple-500 accent-purple-600 cursor-pointer disabled:opacity-40 align-middle"
                          />
                        </th>
                        <th className="sticky top-0 z-20 bg-slate-50 border-b border-slate-200 px-2.5 py-2.5">
                          Registration ID
                        </th>
                        <th className="sticky top-0 z-20 bg-slate-50 border-b border-slate-200 px-2.5 py-2.5">
                          Participant
                        </th>
                        <th className="sticky top-0 z-20 bg-slate-50 border-b border-slate-200 px-2.5 py-2.5">
                          Category
                        </th>
                        <th className="sticky top-0 z-20 bg-slate-50 border-b border-slate-200 px-2.5 py-2.5">
                          Food Preference
                        </th>
                        <th className="sticky top-0 z-20 bg-slate-50 border-b border-slate-200 px-2.5 py-2.5">
                          UTR / Fee
                        </th>
                        <th className="sticky top-0 z-20 bg-slate-50 border-b border-slate-200 px-2.5 py-2.5">
                          Status
                        </th>
                        <th className="sticky top-0 z-20 bg-slate-50 border-b border-slate-200 px-2.5 py-2.5">
                          Abstract
                        </th>
                        <th className="sticky top-0 z-20 bg-slate-50 border-b border-slate-200 px-2.5 py-2.5">
                          Type
                        </th>
                        <th className="sticky top-0 right-0 z-30 bg-[#F5F3FF] text-purple-950 border-b border-purple-200 border-l border-purple-200/80 shadow-[-6px_0_12px_-6px_rgba(15,23,42,0.12)] px-3 py-2.5 w-[216px] min-w-[216px]">
                          <div className="inline-flex items-center gap-1.5">
                            <span>Approval</span>
                            <span
                              title="Registration payment verification is independent from Abstract approval. Sticky column remains visible during horizontal scroll."
                              className="text-purple-500 hover:text-purple-700 cursor-help inline-flex"
                            >
                              <Info className="w-3.5 h-3.5" />
                            </span>
                          </div>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {loadingData ? (
                        <tr>
                          <td colSpan={10} className="p-8 text-center text-slate-400 border-b border-slate-100">
                            Loading registrations...
                          </td>
                        </tr>
                      ) : paginatedRegistrations.length === 0 ? (
                        <tr>
                          <td colSpan={10} className="p-8 text-center text-slate-400 border-b border-slate-100">
                            No matching registrations found.
                          </td>
                        </tr>
                      ) : (
                        paginatedRegistrations.map((reg) => {
                          const foodPrefLabel = formatFoodPreferenceDisplay(reg);
                          const isSelected = selectedRegIds.has(reg.id);
                          const isExpanded = expandedRegId === reg.id;
                          const isPharmaQuest = isPharmaQuestRegistration(reg);
                          const rowBgClass = isSelected
                            ? 'bg-purple-50/60 hover:bg-purple-50/90'
                            : 'bg-white hover:bg-slate-50/90';
                          const stickyCellBgClass = isSelected
                            ? 'bg-[#FAF5FF] group-hover:bg-[#F5EDFF]'
                            : 'bg-white group-hover:bg-[#F8FAFC]';

                          return (
                            <React.Fragment key={reg.id}>
                              <tr className={`group transition-colors align-top ${rowBgClass}`}>
                                {/* Selection Checkbox */}
                                <td className="px-2.5 py-2 border-b border-slate-100 text-center w-10">
                                  <input
                                    type="checkbox"
                                    checked={isSelected}
                                    onChange={() => toggleSelectRegRow(reg.id)}
                                    disabled={processingAction || bulkProcessing}
                                    aria-label={`Select registration ${reg.registrationId || reg.id} (${reg.fullName})`}
                                    className="w-3.5 h-3.5 mt-0.5 rounded border-slate-300 text-purple-600 focus:ring-purple-500 accent-purple-600 cursor-pointer disabled:opacity-40"
                                  />
                                </td>

                                {/* Registration ID */}
                                <td className="px-2.5 py-2 border-b border-slate-100 whitespace-nowrap min-w-[128px]">
                                  <div className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedRegId((prev) => (prev === reg.id ? null : reg.id))
                                      }
                                      className="p-0.5 rounded text-slate-400 hover:text-purple-700 hover:bg-purple-50 cursor-pointer"
                                      title={isExpanded ? 'Collapse registration details' : 'Expand registration details'}
                                      aria-expanded={isExpanded}
                                    >
                                      {isExpanded ? (
                                        <ChevronDown className="w-3.5 h-3.5" />
                                      ) : (
                                        <ChevronRight className="w-3.5 h-3.5" />
                                      )}
                                    </button>
                                    {reg.registrationId ? (
                                      <span className="font-mono font-bold text-[11px] text-purple-700 bg-purple-50 px-1.5 py-0.5 rounded-md border border-purple-200">
                                        {reg.registrationId}
                                      </span>
                                    ) : (
                                      <span className="font-mono text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded-md text-[10.5px] border border-amber-200">
                                        Pending ID
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[9.5px] text-slate-400 font-mono mt-0.5 pl-5">
                                    Ref: {reg.id}
                                  </div>
                                </td>

                                {/* Participant (Compact) */}
                                <td className="px-2.5 py-2 border-b border-slate-100 min-w-[215px] max-w-[265px]">
                                  <div
                                    className="font-bold text-slate-900 leading-tight truncate"
                                    title={formatParticipantDisplayName(reg)}
                                  >
                                    {formatParticipantDisplayName(reg)}
                                  </div>
                                  <div
                                    className="text-[11px] text-slate-600 truncate leading-snug"
                                    title={reg.email}
                                  >
                                    {reg.email}
                                  </div>
                                  <div
                                    className="text-[10.5px] text-slate-500 truncate leading-snug"
                                    title={reg.institution}
                                  >
                                    {reg.institution}
                                  </div>
                                  <div className="mt-1 flex flex-wrap items-center gap-1">
                                    {normalizeInstitutionCategory(reg.institutionCategory) ? (
                                      <span
                                        className={`text-[9.5px] font-semibold px-1.5 py-0.5 rounded border leading-none ${
                                          normalizeInstitutionCategory(reg.institutionCategory) === 'internal'
                                            ? 'bg-purple-50 text-purple-700 border-purple-200'
                                            : 'bg-cyan-50 text-cyan-800 border-cyan-200'
                                        }`}
                                      >
                                        {formatInstitutionCategoryLabel(reg.institutionCategory)}
                                      </span>
                                    ) : (
                                      <select
                                        aria-label={`Classify institution for ${reg.fullName}`}
                                        value=""
                                        disabled={updatingInstCatId === reg.id}
                                        onChange={(e) => {
                                          const val = e.target.value as InstitutionCategoryValue | '';
                                          if (val === 'internal' || val === 'external') {
                                            handleUpdateRegistrationInstitutionCategory(reg, val);
                                          }
                                        }}
                                        className="text-[9.5px] font-semibold px-1.5 py-0.5 rounded border border-amber-300 bg-amber-50 text-amber-800 outline-none cursor-pointer"
                                      >
                                        <option value="">Unclassified · Assign...</option>
                                        <option value="internal">Internal (SRM)</option>
                                        <option value="external">External</option>
                                      </select>
                                    )}

                                    {isPharmaQuest && (
                                      <span
                                        title="Registered for PharmaQuest 2027"
                                        className="inline-flex items-center gap-0.5 text-[9.5px] font-bold px-1.5 py-0.5 rounded border leading-none bg-violet-50 text-violet-800 border-violet-200"
                                      >
                                        <Trophy className="w-2.5 h-2.5 shrink-0" />
                                        <span>PharmaQuest</span>
                                      </span>
                                    )}

                                    {/* Non-UTR Duplicate & Similar-Name Audit Badges */}
                                    {(fullDuplicateAudit.registrationFlagsByDocId.get(reg.id) || [])
                                      .filter((g) => g.type !== 'duplicate_utr')
                                      .map((flagGroup) => (
                                        <button
                                          key={flagGroup.groupId}
                                          type="button"
                                          onClick={() =>
                                            setComparisonTarget({
                                              kind: 'registration',
                                              group: flagGroup,
                                            })
                                          }
                                          title="Click to compare flagged records side by side"
                                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold border cursor-pointer leading-none ${
                                            flagGroup.severity === 'critical'
                                              ? 'bg-red-100 text-red-800 border-red-300 hover:bg-red-200'
                                              : 'bg-amber-100 text-amber-900 border-amber-300 hover:bg-amber-200'
                                          }`}
                                        >
                                          <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                                          <span>{flagGroup.label}</span>
                                        </button>
                                      ))}
                                  </div>
                                </td>

                                {/* Category */}
                                <td className="px-2.5 py-2 border-b border-slate-100 whitespace-nowrap text-slate-700">
                                  <div className="font-medium leading-tight">{reg.category}</div>
                                  <div className="text-[10px] text-slate-400 mt-0.5">
                                    {reg.participationMode || reg.modeOfParticipation}
                                  </div>
                                </td>

                                {/* Food Preference */}
                                <td className="px-2.5 py-2 border-b border-slate-100 whitespace-nowrap">
                                  <span
                                    className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold border ${
                                      foodPrefLabel === 'Vegetarian'
                                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                        : foodPrefLabel === 'Non-Vegetarian'
                                        ? 'bg-rose-50 text-rose-800 border-rose-200'
                                        : foodPrefLabel === 'Not Applicable'
                                        ? 'bg-slate-100 text-slate-500 border-slate-200'
                                        : 'bg-amber-50 text-amber-800 border-amber-200'
                                    }`}
                                  >
                                    {foodPrefLabel}
                                  </span>
                                </td>

                                {/* UTR / Fee */}
                                <td className="px-2.5 py-2 border-b border-slate-100 whitespace-nowrap font-mono min-w-[140px]">
                                  <div className="font-semibold text-slate-800 leading-tight">
                                    ₹{reg.paymentAmount || reg.amount || 2000}
                                  </div>
                                  <div
                                    className="text-[10.5px] text-slate-600 max-w-[155px] truncate mt-0.5"
                                    title={reg.transactionReference}
                                  >
                                    {reg.transactionReference}
                                  </div>
                                  {(() => {
                                    const conflicts = getConflictingRegistrationsForRecord(
                                      reg,
                                      registrations,
                                      duplicateUtrAnalysis
                                    );
                                    if (conflicts.length === 0) return null;
                                    const conflictIds = conflicts
                                      .map((c) => c.registrationId || c.id)
                                      .join(', ');
                                    const utrGroup = (
                                      fullDuplicateAudit.registrationFlagsByDocId.get(reg.id) || []
                                    ).find((g) => g.type === 'duplicate_utr');
                                    return (
                                      <div className="mt-1 space-y-0.5 font-sans">
                                        <button
                                          type="button"
                                          onClick={() => {
                                            if (utrGroup) {
                                              setComparisonTarget({
                                                kind: 'registration',
                                                group: utrGroup,
                                              });
                                            }
                                          }}
                                          title={`Duplicate UTR detected. Click to compare side by side. Matches: ${conflictIds}`}
                                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-100 hover:bg-red-200 text-red-800 border border-red-300 text-[9.5px] font-bold cursor-pointer"
                                        >
                                          <Columns className="w-2.5 h-2.5 shrink-0" />
                                          <span>Duplicate UTR ({conflicts.length + 1})</span>
                                        </button>
                                        <div className="text-[9.5px] text-red-700 font-mono whitespace-normal max-w-[160px] leading-tight">
                                          Matches: {conflictIds}
                                        </div>
                                        {reg.duplicateUtrExceptionApproved && (
                                          <span
                                            title={`Authorised exception by ${reg.duplicateUtrExceptionApprovedBy || 'Org. Secretary'}: ${reg.duplicateUtrExceptionReason || ''}`}
                                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[9px] font-bold"
                                          >
                                            Exception Approved
                                          </span>
                                        )}
                                      </div>
                                    );
                                  })()}
                                </td>

                                {/* Status */}
                                <td className="px-2.5 py-2 border-b border-slate-100 whitespace-nowrap min-w-[155px]">
                                  <span
                                    className={`px-2 py-0.5 rounded-full text-[9.5px] font-bold uppercase ${
                                      reg.paymentStatus === 'Verified'
                                        ? 'bg-emerald-100 text-emerald-800'
                                        : reg.paymentStatus === 'Rejected'
                                        ? 'bg-red-100 text-red-800'
                                        : 'bg-amber-100 text-amber-800'
                                    }`}
                                  >
                                    {reg.paymentStatus}
                                  </span>
                                  {(() => {
                                    const regView = resolveRegistrationEmailView(reg, emailLogMap);
                                    const {
                                      doneEventId: doneId,
                                      confEventId: confId,
                                      doneLog,
                                      confLog,
                                      doneStatus,
                                      confStatus,
                                      isVerified,
                                    } = regView;

                                    return (
                                      <div className="mt-1 flex flex-wrap items-center gap-1 text-[9px]">
                                        <span
                                          className={`px-1.5 py-0.5 rounded font-semibold ${
                                            doneStatus === 'Sent'
                                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                              : doneStatus === 'Already Sent'
                                              ? 'bg-sky-50 text-sky-700 border border-sky-200'
                                              : doneStatus === 'Duplicate Suppressed'
                                              ? 'bg-orange-50 text-orange-700 border border-orange-200'
                                              : doneStatus === 'Failed'
                                              ? 'bg-red-50 text-red-700 border border-red-200'
                                              : doneStatus === 'Pending'
                                              ? 'bg-amber-50 text-amber-700 border border-amber-200'
                                              : 'bg-slate-50 text-slate-400 border border-slate-200'
                                          }`}
                                          title={
                                            doneStatus === 'Already Sent'
                                              ? `Registration Done Email: Already Sent previously (no new email sent)${
                                                  regView.doneSentAt
                                                    ? ` · Original dispatch: ${new Date(regView.doneSentAt).toLocaleString('en-IN')}`
                                                    : ''
                                                }`
                                              : regView.doneError || `Registration Done Email: ${doneStatus}`
                                          }
                                        >
                                          Done: {doneStatus}
                                        </span>
                                        {doneStatus === 'Failed' && (
                                          <button
                                            type="button"
                                            disabled={retryingEmailEventId === doneId}
                                            onClick={() =>
                                              handleRetryOrSendEmail({
                                                eventId: doneId,
                                                eventType: 'registration_received',
                                                registration: reg,
                                              })
                                            }
                                            className="px-1.5 py-0.5 rounded bg-red-600 hover:bg-red-700 text-white font-bold cursor-pointer disabled:opacity-50"
                                          >
                                            {retryingEmailEventId === doneId ? '...' : 'Retry'}
                                          </button>
                                        )}
                                        {(isVerified || confLog) && (
                                          <>
                                            <span
                                              className={`px-1.5 py-0.5 rounded font-semibold ${
                                                confStatus === 'Sent'
                                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                                  : confStatus === 'Already Sent'
                                                  ? 'bg-sky-50 text-sky-700 border border-sky-200'
                                                  : confStatus === 'Duplicate Suppressed'
                                                  ? 'bg-orange-50 text-orange-700 border border-orange-200'
                                                  : confStatus === 'Failed'
                                                  ? 'bg-red-50 text-red-700 border border-red-200'
                                                  : confStatus === 'Pending'
                                                  ? 'bg-amber-50 text-amber-700 border border-amber-200'
                                                  : 'bg-slate-50 text-slate-400 border border-slate-200'
                                              }`}
                                              title={
                                                confStatus === 'Already Sent'
                                                  ? `Registration Confirmation Email: Already Sent previously (no new email sent)${
                                                      regView.confSentAt
                                                        ? ` · Original dispatch: ${new Date(regView.confSentAt).toLocaleString('en-IN')}`
                                                        : ''
                                                    }`
                                                  : regView.confError ||
                                                    `Registration Confirmation Email: ${confStatus}`
                                              }
                                            >
                                              Conf: {confStatus}
                                            </span>
                                            {(confStatus === 'Failed' ||
                                              (isVerified && confStatus === 'Not Sent')) && (
                                              <button
                                                type="button"
                                                disabled={retryingEmailEventId === confId}
                                                onClick={() =>
                                                  handleRetryOrSendEmail({
                                                    eventId: confId,
                                                    eventType: 'registration_confirmation',
                                                    registration: reg,
                                                  })
                                                }
                                                className="px-1.5 py-0.5 rounded bg-purple-600 hover:bg-purple-700 text-white font-bold cursor-pointer disabled:opacity-50"
                                              >
                                                {retryingEmailEventId === confId
                                                  ? '...'
                                                  : confStatus === 'Failed'
                                                  ? 'Retry'
                                                  : 'Send'}
                                              </button>
                                            )}
                                          </>
                                        )}
                                      </div>
                                    );
                                  })()}
                                </td>

                                {/* Abstract Link */}
                                <td className="px-2.5 py-2 border-b border-slate-100 whitespace-nowrap">
                                  {reg.linkedAbstractId ? (
                                    <span className="font-mono text-[10.5px] text-purple-700 font-semibold bg-purple-50 border border-purple-200/70 px-1.5 py-0.5 rounded">
                                      {reg.linkedAbstractId}
                                    </span>
                                  ) : (
                                    <span className="text-slate-400 text-[10.5px]">None</span>
                                  )}
                                </td>

                                {/* Record Type Badge */}
                                <td className="px-2.5 py-2 border-b border-slate-100 whitespace-nowrap">
                                  <button
                                    type="button"
                                    onClick={() => toggleRecordType('registrations', reg.id, reg.recordType)}
                                    className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono font-bold cursor-pointer ${
                                      reg.recordType === 'test'
                                        ? 'bg-amber-100 text-amber-800 hover:bg-amber-200'
                                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                                    }`}
                                    title="Click to toggle Test/Live tag"
                                  >
                                    {(reg.recordType || 'live').toUpperCase()}
                                  </button>
                                </td>

                                {/* Sticky Right Approval Column */}
                                <td
                                  className={`sticky right-0 z-10 px-3 py-2 border-b border-slate-100 border-l border-purple-200/70 shadow-[-6px_0_12px_-6px_rgba(15,23,42,0.12)] whitespace-nowrap w-[216px] min-w-[216px] transition-colors ${stickyCellBgClass}`}
                                >
                                  <div className="space-y-1.5">
                                    {/* Primary Individual Approve / Reject Controls */}
                                    <div className="flex items-center gap-1.5">
                                      {reg.paymentStatus === 'Verified' ? (
                                        <span className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold text-[11px]">
                                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                          <span>Approved</span>
                                        </span>
                                      ) : reg.paymentStatus === 'Rejected' ? (
                                        <>
                                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-red-50 text-red-700 border border-red-200 font-bold text-[10.5px]">
                                            <XCircle className="w-3 h-3 text-red-600" />
                                            <span>Rejected</span>
                                          </span>
                                          <button
                                            type="button"
                                            onClick={() => handleVerifyPayment(reg)}
                                            disabled={processingAction || bulkProcessing}
                                            className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 font-semibold text-[11px] cursor-pointer disabled:opacity-50 transition-colors"
                                            title="Re-verify payment and approve registration"
                                          >
                                            <Check className="w-3 h-3 text-emerald-600 stroke-[2.5]" />
                                            <span>Approve</span>
                                          </button>
                                        </>
                                      ) : (
                                        <>
                                          <button
                                            type="button"
                                            onClick={() => handleVerifyPayment(reg)}
                                            disabled={processingAction || bulkProcessing}
                                            className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 font-semibold text-[11px] cursor-pointer disabled:opacity-50 transition-colors"
                                            title="Verify payment and approve registration"
                                          >
                                            <Check className="w-3.5 h-3.5 text-emerald-600 stroke-[2.5]" />
                                            <span>Approve</span>
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => handleRejectPayment(reg)}
                                            disabled={processingAction || bulkProcessing}
                                            className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 border border-red-300 font-semibold text-[11px] cursor-pointer disabled:opacity-50 transition-colors"
                                            title="Reject payment verification"
                                          >
                                            <X className="w-3.5 h-3.5 text-red-600 stroke-[2.5]" />
                                            <span>Reject</span>
                                          </button>
                                        </>
                                      )}
                                    </div>

                                    {/* Preserved Secondary Inspection & Document Actions */}
                                    <div className="flex items-center justify-between gap-1 pt-0.5">
                                      <div className="flex items-center gap-1">
                                        <button
                                          type="button"
                                          onClick={() => setPreviewProofReg(reg)}
                                          className="px-1.5 py-0.5 bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 font-semibold rounded text-[10px] cursor-pointer inline-flex items-center gap-0.5"
                                          title="View Payment Proof Attachment"
                                        >
                                          <Eye className="w-3 h-3" />
                                          <span>Proof</span>
                                        </button>

                                        <button
                                          type="button"
                                          onClick={() =>
                                            openPdfPreview({
                                              title: 'Registration Receipt PDF',
                                              subtitle: `${reg.registrationId || reg.id} · ${formatParticipantDisplayName(reg)}`,
                                              build: () => createRegistrationSubmissionReceiptPreviewUrl(reg),
                                              onDownload: () => generateRegistrationSubmissionReceiptPDF(reg),
                                            })
                                          }
                                          className="px-1.5 py-0.5 bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 font-semibold rounded text-[10px] cursor-pointer inline-flex items-center gap-0.5"
                                          title="Preview Registration Receipt PDF"
                                        >
                                          <FileText className="w-3 h-3" />
                                          <span>Rcpt</span>
                                        </button>

                                        {reg.paymentStatus === 'Verified' &&
                                          reg.registrationStatus === 'Approved' && (
                                            <>
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  openPdfPreview({
                                                    title: 'Registration Confirmation PDF',
                                                    subtitle: `${reg.registrationId || reg.id} · ${formatParticipantDisplayName(reg)}`,
                                                    build: () => createRegistrationConfirmationPreviewUrl(reg),
                                                    onDownload: () => generateRegistrationReceiptPDF(reg),
                                                  })
                                                }
                                                className="px-1.5 py-0.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 font-semibold rounded text-[10px] cursor-pointer inline-flex items-center gap-0.5"
                                                title="Preview Official Registration Confirmation PDF"
                                              >
                                                <span>PDF</span>
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => generateRegistrationReceiptPDF(reg)}
                                                className="p-0.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded cursor-pointer inline-flex items-center"
                                                title="Download Official Registration Confirmation PDF"
                                              >
                                                <Download className="w-3 h-3" />
                                              </button>
                                            </>
                                          )}
                                      </div>

                                      <div className="flex items-center gap-0.5">
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setSelectedReg(reg);
                                            setActionRemarks(reg.adminRemarks || '');
                                          }}
                                          className="px-1.5 py-0.5 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-semibold rounded text-[10px] cursor-pointer"
                                          title="Open full registration scrutiny modal"
                                        >
                                          Details
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setRegToDelete(reg)}
                                          className="p-0.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded cursor-pointer inline-flex items-center"
                                          title="Delete Registration"
                                        >
                                          <Trash2 className="w-3 h-3" />
                                        </button>
                                      </div>
                                    </div>
                                  </div>
                                </td>
                              </tr>

                              {/* Optional Expandable Registration Detail Row */}
                              {isExpanded && (
                                <tr className="bg-slate-50/90">
                                  <td
                                    colSpan={10}
                                    className="px-4 py-2.5 border-b border-slate-200 text-[11px] text-slate-700"
                                  >
                                    <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5">
                                      <div>
                                        <span className="text-[9.5px] uppercase font-bold text-slate-400 block">
                                          Mobile
                                        </span>
                                        <span className="font-mono text-slate-800">{reg.mobile || '—'}</span>
                                      </div>
                                      <div>
                                        <span className="text-[9.5px] uppercase font-bold text-slate-400 block">
                                          City / Country
                                        </span>
                                        <span>
                                          {[reg.city, reg.country].filter(Boolean).join(', ') || '—'}
                                        </span>
                                      </div>
                                      <div>
                                        <span className="text-[9.5px] uppercase font-bold text-slate-400 block">
                                          Course / Designation
                                        </span>
                                        <span>{formatAcademicProfileSummary(reg) || '—'}</span>
                                      </div>
                                      <div>
                                        <span className="text-[9.5px] uppercase font-bold text-slate-400 block">
                                          Presentation Opt-In
                                        </span>
                                        <span>{formatRegistrationPresentationPlan(reg)}</span>
                                      </div>
                                      <div>
                                        <span className="text-[9.5px] uppercase font-bold text-slate-400 block">
                                          PharmaQuest 2027
                                        </span>
                                        <span className={isPharmaQuest ? 'font-bold text-purple-700' : ''}>
                                          {isPharmaQuest ? 'Yes' : 'No'}
                                        </span>
                                      </div>
                                      <div>
                                        <span className="text-[9.5px] uppercase font-bold text-slate-400 block">
                                          Payment Mode / Remarks
                                        </span>
                                        <span className="truncate block" title={reg.adminRemarks || reg.paymentMode || ''}>
                                          {reg.paymentMode || '—'}
                                          {reg.adminRemarks ? ` · ${reg.adminRemarks}` : ''}
                                        </span>
                                      </div>
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                <TablePaginationBar
                  currentPage={safeRegPage}
                  totalPages={regTotalPages}
                  pageSize={regPageSize}
                  totalItems={filteredRegistrations.length}
                  itemLabel="registrations"
                  onPageChange={setRegPage}
                />
              </div>
            </div>
          )}

          {/* ================================================================= */}
          {/* MODULE 3: ABSTRACT MANAGEMENT */}
          {/* ================================================================= */}
          {activeTab === 'abstracts' && (
            <div className="space-y-4 animate-in fade-in duration-150">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold text-slate-900 font-heading">
                    Abstract Management
                  </h2>
                  <p className="text-xs text-slate-500">
                    Review scientific abstracts, update evaluation statuses, and download official acceptance letters.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleDownloadAllAbstractsWord(false)}
                    disabled={exportingWord}
                    className="px-3 py-1.5 rounded-lg bg-[#0F1B4B] hover:bg-slate-800 disabled:opacity-60 disabled:cursor-not-allowed text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shadow-xs transition-colors"
                    title="Compile matching abstracts into one formatted A4 Word document (.docx)"
                  >
                    {exportingWord ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        <span>Compiling Word...</span>
                      </>
                    ) : (
                      <>
                        <FileText className="w-3.5 h-3.5 text-cyan-300" />
                        <span>
                          {absInstitutionFilter === 'all'
                            ? 'Download All Abstracts (Word)'
                            : `Download ${
                                absInstitutionFilter === 'internal' ? 'Internal' : 'External'
                              } Abstracts (Word)`}
                        </span>
                      </>
                    )}
                  </button>

                  {absInstitutionFilter !== 'all' && (
                    <button
                      type="button"
                      onClick={() => handleDownloadAllAbstractsWord(true)}
                      disabled={exportingWord}
                      className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-60 text-slate-700 border border-slate-200 text-xs font-semibold flex items-center gap-1 cursor-pointer shadow-2xs"
                      title="Download all abstracts regardless of institution filter"
                    >
                      <FileText className="w-3.5 h-3.5 text-[#0F1B4B]" />
                      <span>All (Word)</span>
                    </button>
                  )}

                  <button
                    onClick={() =>
                      exportAbstractsToExcel(
                        filteredAbstracts,
                        absInstitutionFilter === 'internal'
                          ? 'AICONDD_Internal_Abstract_Submissions_2027.xlsx'
                          : absInstitutionFilter === 'external'
                          ? 'AICONDD_External_Abstract_Submissions_2027.xlsx'
                          : 'AICONDD_Abstract_Submissions_2027.xlsx',
                        registrations
                      )
                    }
                    className="px-3 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shadow-xs"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>
                      {absInstitutionFilter === 'all'
                        ? 'Export Abstracts (.xlsx)'
                        : `Export ${absInstitutionFilter === 'internal' ? 'Internal' : 'External'} (.xlsx)`}
                    </span>
                  </button>

                  {absInstitutionFilter !== 'all' && (
                    <button
                      onClick={() =>
                        exportAbstractsToExcel(
                          visibleAbstracts,
                          'AICONDD_All_Abstract_Submissions_2027.xlsx',
                          registrations
                        )
                      }
                      className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs font-semibold flex items-center gap-1 cursor-pointer shadow-2xs"
                      title="Export all abstracts regardless of institution filter"
                    >
                      <Download className="w-3.5 h-3.5 text-purple-600" />
                      <span>All (.xlsx)</span>
                    </button>
                  )}
                </div>
              </div>

              {wordExportFeedback && (
                <div
                  className={`p-3.5 rounded-xl border text-xs flex items-start justify-between gap-3 ${
                    wordExportFeedback.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : wordExportFeedback.type === 'warning'
                      ? 'bg-amber-50 border-amber-200 text-amber-900'
                      : 'bg-red-50 border-red-200 text-red-900'
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    {wordExportFeedback.type === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle
                        className={`w-4 h-4 shrink-0 mt-0.5 ${
                          wordExportFeedback.type === 'warning'
                            ? 'text-amber-600'
                            : 'text-red-600'
                        }`}
                      />
                    )}
                    <div className="space-y-1">
                      <div className="font-bold">{wordExportFeedback.title}</div>
                      <div>{wordExportFeedback.message}</div>
                      {wordExportFeedback.flaggedIds &&
                        wordExportFeedback.flaggedIds.length > 0 && (
                          <div className="font-mono text-[11px] pt-0.5">
                            Flagged Abstract ID(s):{' '}
                            {wordExportFeedback.flaggedIds.join(', ')}
                          </div>
                        )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setWordExportFeedback(null)}
                    className="p-0.5 rounded hover:bg-black/5 cursor-pointer shrink-0"
                    aria-label="Dismiss notification"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              {/* ================================================================= */}
              {/* ABSTRACT OVERVIEW SUMMARY CARDS (4 KPIs + TYPE + 7 TRACKS) */}
              {/* ================================================================= */}
              <div className="space-y-3">
                {/* 4 Top Summary Cards */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
                  {/* Card 1: Total Abstracts */}
                  <button
                    type="button"
                    aria-pressed={absStatusFilter === 'all' && presentationDashboardFilter === 'all'}
                    onClick={() => {
                      setPresentationDashboardFilter('all');
                      setShowPendingBreakdown(false);
                      setAbsStatusFilter('all');
                    }}
                    className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer flex items-center gap-3 bg-gradient-to-br from-indigo-50/85 via-white to-blue-50/70 ${
                      absStatusFilter === 'all' && presentationDashboardFilter === 'all'
                        ? 'border-indigo-400 ring-2 ring-indigo-500/20 shadow-xs'
                        : 'border-indigo-200/80 hover:border-indigo-300'
                    }`}
                  >
                    <div className="w-10 h-10 rounded-xl bg-indigo-100/90 text-indigo-700 flex items-center justify-center shrink-0">
                      <FileText className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[11px] font-semibold text-slate-600 truncate">
                        Total Abstracts
                      </div>
                      <div className="text-2xl font-extrabold text-slate-900 font-heading tabular-nums leading-tight mt-0.5">
                        {abstractOverviewSummary.total}
                      </div>
                    </div>
                  </button>

                  {/* Card 2: Pending Approval */}
                  <button
                    type="button"
                    aria-pressed={absStatusFilter === 'pending'}
                    onClick={() => {
                      setPresentationDashboardFilter('all');
                      setShowPendingBreakdown(false);
                      setAbsStatusFilter((prev) => (prev === 'pending' ? 'all' : 'pending'));
                    }}
                    className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer flex items-center gap-3 bg-gradient-to-br from-amber-50/85 via-white to-orange-50/70 ${
                      absStatusFilter === 'pending'
                        ? 'border-amber-500 ring-2 ring-amber-500/20 shadow-xs'
                        : 'border-amber-200/80 hover:border-amber-300'
                    }`}
                  >
                    <div className="w-10 h-10 rounded-xl bg-amber-100/90 text-amber-700 flex items-center justify-center shrink-0">
                      <Hourglass className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[11px] font-semibold text-amber-900 truncate">
                        Pending Approval
                      </div>
                      <div className="text-2xl font-extrabold text-amber-950 font-heading tabular-nums leading-tight mt-0.5">
                        {abstractOverviewSummary.pendingApproval}
                      </div>
                    </div>
                  </button>

                  {/* Card 3: Approved */}
                  <button
                    type="button"
                    aria-pressed={absStatusFilter === 'Accepted'}
                    onClick={() => {
                      setPresentationDashboardFilter('all');
                      setShowPendingBreakdown(false);
                      setAbsStatusFilter((prev) => (prev === 'Accepted' ? 'all' : 'Accepted'));
                    }}
                    className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer flex items-center gap-3 bg-gradient-to-br from-emerald-50/85 via-white to-teal-50/70 ${
                      absStatusFilter === 'Accepted'
                        ? 'border-emerald-500 ring-2 ring-emerald-500/20 shadow-xs'
                        : 'border-emerald-200/80 hover:border-emerald-300'
                    }`}
                  >
                    <div className="w-10 h-10 rounded-xl bg-emerald-100/90 text-emerald-700 flex items-center justify-center shrink-0">
                      <CheckCircle2 className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[11px] font-semibold text-emerald-900 truncate">
                        Approved
                      </div>
                      <div className="text-2xl font-extrabold text-emerald-950 font-heading tabular-nums leading-tight mt-0.5">
                        {abstractOverviewSummary.approved}
                      </div>
                    </div>
                  </button>

                  {/* Card 4: Rejected */}
                  <button
                    type="button"
                    aria-pressed={absStatusFilter === 'Rejected'}
                    onClick={() => {
                      setPresentationDashboardFilter('all');
                      setShowPendingBreakdown(false);
                      setAbsStatusFilter((prev) => (prev === 'Rejected' ? 'all' : 'Rejected'));
                    }}
                    className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer flex items-center gap-3 bg-gradient-to-br from-rose-50/85 via-white to-red-50/70 ${
                      absStatusFilter === 'Rejected'
                        ? 'border-rose-500 ring-2 ring-rose-500/20 shadow-xs'
                        : 'border-rose-200/80 hover:border-rose-300'
                    }`}
                  >
                    <div className="w-10 h-10 rounded-xl bg-rose-100/90 text-rose-700 flex items-center justify-center shrink-0">
                      <XCircle className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[11px] font-semibold text-rose-900 truncate">
                        Rejected
                      </div>
                      <div className="text-2xl font-extrabold text-rose-950 font-heading tabular-nums leading-tight mt-0.5">
                        {abstractOverviewSummary.rejected}
                      </div>
                    </div>
                  </button>
                </div>

                {/* Second Summary Row: Oral / Poster Breakdown + 7 Canonical Scientific Tracks */}
                <div className="grid grid-cols-1 xl:grid-cols-12 gap-3">
                  {/* Abstracts by Type (Oral / Poster) */}
                  <div className="xl:col-span-4 bg-white/85 backdrop-blur-md p-3.5 rounded-2xl border border-slate-200/90 shadow-2xs space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-bold text-slate-800">
                        Abstracts by Type
                      </div>
                      {absTypeFilter !== 'all' && (
                        <button
                          type="button"
                          onClick={() => setAbsTypeFilter('all')}
                          className="text-[10.5px] font-semibold text-purple-700 hover:underline cursor-pointer"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        aria-pressed={absTypeFilter === 'oral'}
                        onClick={() => {
                          setPresentationDashboardFilter('all');
                          setAbsTypeFilter((prev) => (prev === 'oral' ? 'all' : 'oral'));
                        }}
                        className={`px-3 py-2 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between gap-2 ${
                          absTypeFilter === 'oral'
                            ? 'bg-indigo-600 text-white border-indigo-700 shadow-xs'
                            : 'bg-indigo-50/70 hover:bg-indigo-100/70 text-slate-800 border-indigo-200/80'
                        }`}
                      >
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                          <Mic
                            className={`w-3.5 h-3.5 shrink-0 ${
                              absTypeFilter === 'oral' ? 'text-white' : 'text-indigo-600'
                            }`}
                          />
                          <span>Oral</span>
                        </span>
                        <span className="text-sm font-extrabold font-heading tabular-nums">
                          {abstractOverviewSummary.oralCount}
                        </span>
                      </button>

                      <button
                        type="button"
                        aria-pressed={absTypeFilter === 'poster'}
                        onClick={() => {
                          setPresentationDashboardFilter('all');
                          setAbsTypeFilter((prev) => (prev === 'poster' ? 'all' : 'poster'));
                        }}
                        className={`px-3 py-2 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between gap-2 ${
                          absTypeFilter === 'poster'
                            ? 'bg-purple-600 text-white border-purple-700 shadow-xs'
                            : 'bg-purple-50/70 hover:bg-purple-100/70 text-slate-800 border-purple-200/80'
                        }`}
                      >
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                          <Presentation
                            className={`w-3.5 h-3.5 shrink-0 ${
                              absTypeFilter === 'poster' ? 'text-white' : 'text-purple-600'
                            }`}
                          />
                          <span>Poster</span>
                        </span>
                        <span className="text-sm font-extrabold font-heading tabular-nums">
                          {abstractOverviewSummary.posterCount}
                        </span>
                      </button>
                    </div>
                  </div>

                  {/* Abstracts by Scientific Track (All 7 Canonical Conference Tracks) */}
                  <div className="xl:col-span-8 bg-white/85 backdrop-blur-md p-3.5 rounded-2xl border border-slate-200/90 shadow-2xs space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-bold text-slate-800">
                        Abstracts by Track
                      </div>
                      {absTrackFilter !== 'all' && (
                        <button
                          type="button"
                          onClick={() => setAbsTrackFilter('all')}
                          className="text-[10.5px] font-semibold text-purple-700 hover:underline cursor-pointer"
                        >
                          Show All Tracks
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {CANONICAL_CONFERENCE_TRACKS.map((track) => {
                        const count = abstractOverviewSummary.trackCounts[track.id] ?? 0;
                        const isSelectedTrack = absTrackFilter === track.id;
                        return (
                          <button
                            key={track.id}
                            type="button"
                            aria-pressed={isSelectedTrack}
                            title={`${track.fullTitle} (${count})`}
                            onClick={() => {
                              setPresentationDashboardFilter('all');
                              setAbsTrackFilter((prev) => (prev === track.id ? 'all' : track.id));
                            }}
                            className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-semibold transition-all cursor-pointer inline-flex items-center gap-1.5 ${
                              isSelectedTrack
                                ? 'bg-purple-600 text-white border-purple-700 shadow-xs'
                                : 'bg-indigo-50/60 hover:bg-purple-50 text-indigo-950 border-indigo-200/80 hover:border-purple-300'
                            }`}
                          >
                            <span>{track.shortLabel}</span>
                            <span
                              className={`px-1.5 py-0.5 rounded-md text-[10.5px] font-extrabold tabular-nums leading-none ${
                                isSelectedTrack
                                  ? 'bg-white/20 text-white'
                                  : 'bg-white text-purple-900 border border-indigo-200/80'
                              }`}
                            >
                              {count}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>

              {/* ================================================================= */}
              {/* INSTITUTION SCOPE + COLLAPSIBLE SCIENTIFIC PRESENTATION PIPELINE */}
              {/* ================================================================= */}
              <div className="bg-white/80 backdrop-blur-md rounded-2xl border border-slate-200/90 shadow-2xs p-3.5 space-y-3">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {/* Segmented Institution Filter for Abstract Management */}
                    <div
                      role="group"
                      aria-label="Filter abstracts and dashboard by institution category"
                      className="inline-flex items-center bg-slate-100/90 p-1 rounded-xl border border-slate-200/90 text-[11px] font-semibold"
                    >
                      {(
                        [
                          { id: 'all', label: 'All Abstracts' },
                          { id: 'internal', label: 'Internal Participants' },
                          { id: 'external', label: 'External Participants' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={absInstitutionFilter === opt.id}
                          onClick={() => setAbsInstitutionFilter(opt.id)}
                          className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer ${
                            absInstitutionFilter === opt.id
                              ? 'bg-white text-purple-900 shadow-xs border border-slate-200/80'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    {presentationDashboardFilter !== 'all' && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-semibold text-purple-900 bg-purple-50 border border-purple-200 px-2.5 py-1 rounded-lg">
                          Pipeline Filter: {activeDashboardFilterLabel[presentationDashboardFilter]}
                        </span>
                        <button
                          type="button"
                          onClick={handleClearPresentationFilter}
                          className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Clear</span>
                        </button>
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    aria-expanded={showPresentationAnalytics || presentationDashboardFilter !== 'all'}
                    onClick={() => setShowPresentationAnalytics((prev) => !prev)}
                    className="inline-flex items-center justify-between lg:justify-end gap-2 px-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50/90 hover:bg-purple-50/70 text-[11px] font-semibold text-slate-700 cursor-pointer transition-colors"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5 text-purple-600" />
                      <span>
                        Presentation Opt-In &amp; Allocation Pipeline (Opted-in:{' '}
                        {presentationMetrics.counts.registeredForPresentation} · Pending:{' '}
                        {presentationMetrics.counts.abstractsPendingTotal})
                      </span>
                    </span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 text-slate-500 transition-transform ${
                        showPresentationAnalytics || presentationDashboardFilter !== 'all'
                          ? 'rotate-180'
                          : ''
                      }`}
                    />
                  </button>
                </div>

                {(showPresentationAnalytics || presentationDashboardFilter !== 'all') && (
                  <div className="space-y-3 pt-1 border-t border-slate-100 animate-in fade-in duration-150">
                    {/* Six Compact Glassmorphic Statistic Cards */}
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 sm:gap-3">
                      {/* Card 1: Registered for Presentation */}
                      <button
                        type="button"
                        aria-pressed={presentationDashboardFilter === 'registered'}
                        onClick={() => handleSelectPresentationCardFilter('registered')}
                        className={`p-3 rounded-xl border backdrop-blur-sm text-left transition-all cursor-pointer flex flex-col justify-between min-h-[90px] bg-gradient-to-br from-indigo-50/90 via-white/80 to-blue-50/80 ${
                          presentationDashboardFilter === 'registered'
                            ? 'border-indigo-500 ring-2 ring-indigo-500/25 shadow-sm'
                            : 'border-indigo-200/80 hover:border-indigo-300 hover:shadow-xs'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 w-full">
                          <span className="text-[11px] font-semibold text-slate-700 leading-tight">
                            Registered for Presentation
                          </span>
                          <div className="w-7 h-7 rounded-lg bg-indigo-100/90 text-indigo-700 flex items-center justify-center shrink-0">
                            <Users className="w-3.5 h-3.5" />
                          </div>
                        </div>
                        <div className="pt-2 flex items-baseline justify-between">
                          <span className="text-2xl font-extrabold text-indigo-950 font-heading tabular-nums">
                            {presentationMetrics.counts.registeredForPresentation}
                          </span>
                          <span className="text-[10px] font-medium text-indigo-600">
                            Opted-in
                          </span>
                        </div>
                      </button>

                      {/* Card 2: Abstracts Submitted */}
                      <button
                        type="button"
                        aria-pressed={presentationDashboardFilter === 'submitted'}
                        onClick={() => handleSelectPresentationCardFilter('submitted')}
                        className={`p-3 rounded-xl border backdrop-blur-sm text-left transition-all cursor-pointer flex flex-col justify-between min-h-[90px] bg-gradient-to-br from-purple-50/90 via-white/80 to-violet-50/80 ${
                          presentationDashboardFilter === 'submitted'
                            ? 'border-purple-500 ring-2 ring-purple-500/25 shadow-sm'
                            : 'border-purple-200/80 hover:border-purple-300 hover:shadow-xs'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 w-full">
                          <span className="text-[11px] font-semibold text-slate-700 leading-tight">
                            Abstracts Submitted
                          </span>
                          <div className="w-7 h-7 rounded-lg bg-purple-100/90 text-purple-700 flex items-center justify-center shrink-0">
                            <FileCheck2 className="w-3.5 h-3.5" />
                          </div>
                        </div>
                        <div className="pt-2 flex items-baseline justify-between">
                          <span className="text-2xl font-extrabold text-purple-950 font-heading tabular-nums">
                            {presentationMetrics.counts.abstractsSubmitted}
                          </span>
                          <span className="text-[10px] font-medium text-purple-600">
                            Received
                          </span>
                        </div>
                      </button>

                      {/* Card 3: Abstracts Pending */}
                      <button
                        type="button"
                        aria-expanded={showPendingBreakdown}
                        aria-pressed={
                          presentationDashboardFilter === 'pending_all' ||
                          presentationDashboardFilter === 'not_submitted' ||
                          presentationDashboardFilter === 'awaiting_decision'
                        }
                        onClick={handleTogglePendingCard}
                        className={`p-3 rounded-xl border backdrop-blur-sm text-left transition-all cursor-pointer flex flex-col justify-between min-h-[90px] bg-gradient-to-br from-amber-50/90 via-white/80 to-orange-50/80 ${
                          presentationDashboardFilter === 'pending_all' ||
                          presentationDashboardFilter === 'not_submitted' ||
                          presentationDashboardFilter === 'awaiting_decision'
                            ? 'border-amber-500 ring-2 ring-amber-500/25 shadow-sm'
                            : 'border-amber-200/80 hover:border-amber-300 hover:shadow-xs'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 w-full">
                          <span className="text-[11px] font-semibold text-slate-700 leading-tight">
                            Abstracts Pending
                          </span>
                          <div className="w-7 h-7 rounded-lg bg-amber-100/90 text-amber-700 flex items-center justify-center shrink-0">
                            <Clock className="w-3.5 h-3.5" />
                          </div>
                        </div>
                        <div className="pt-2 flex items-baseline justify-between gap-1">
                          <span className="text-2xl font-extrabold text-amber-950 font-heading tabular-nums">
                            {presentationMetrics.counts.abstractsPendingTotal}
                          </span>
                          <span className="text-[10px] font-semibold text-amber-700 inline-flex items-center gap-0.5">
                            <span>Breakdown</span>
                            <ChevronDown
                              className={`w-3 h-3 transition-transform ${
                                showPendingBreakdown ? 'rotate-180' : ''
                              }`}
                            />
                          </span>
                        </div>
                      </button>

                      {/* Card 4: Oral Allotted */}
                      <button
                        type="button"
                        aria-pressed={presentationDashboardFilter === 'oral_allotted'}
                        onClick={() => handleSelectPresentationCardFilter('oral_allotted')}
                        className={`p-3 rounded-xl border backdrop-blur-sm text-left transition-all cursor-pointer flex flex-col justify-between min-h-[90px] bg-gradient-to-br from-emerald-50/90 via-white/80 to-teal-50/80 ${
                          presentationDashboardFilter === 'oral_allotted'
                            ? 'border-emerald-500 ring-2 ring-emerald-500/25 shadow-sm'
                            : 'border-emerald-200/80 hover:border-emerald-300 hover:shadow-xs'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 w-full">
                          <span className="text-[11px] font-semibold text-slate-700 leading-tight">
                            Oral Allotted
                          </span>
                          <div className="w-7 h-7 rounded-lg bg-emerald-100/90 text-emerald-700 flex items-center justify-center shrink-0">
                            <Mic className="w-3.5 h-3.5" />
                          </div>
                        </div>
                        <div className="pt-2 flex items-baseline justify-between">
                          <span className="text-2xl font-extrabold text-emerald-950 font-heading tabular-nums">
                            {presentationMetrics.counts.oralAllotted}
                          </span>
                          <span className="text-[10px] font-medium text-emerald-700">
                            Allocated
                          </span>
                        </div>
                      </button>

                      {/* Card 5: Poster Allotted */}
                      <button
                        type="button"
                        aria-pressed={presentationDashboardFilter === 'poster_allotted'}
                        onClick={() => handleSelectPresentationCardFilter('poster_allotted')}
                        className={`p-3 rounded-xl border backdrop-blur-sm text-left transition-all cursor-pointer flex flex-col justify-between min-h-[90px] bg-gradient-to-br from-cyan-50/90 via-white/80 to-sky-50/80 ${
                          presentationDashboardFilter === 'poster_allotted'
                            ? 'border-cyan-500 ring-2 ring-cyan-500/25 shadow-sm'
                            : 'border-cyan-200/80 hover:border-cyan-300 hover:shadow-xs'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 w-full">
                          <span className="text-[11px] font-semibold text-slate-700 leading-tight">
                            Poster Allotted
                          </span>
                          <div className="w-7 h-7 rounded-lg bg-cyan-100/90 text-cyan-700 flex items-center justify-center shrink-0">
                            <Presentation className="w-3.5 h-3.5" />
                          </div>
                        </div>
                        <div className="pt-2 flex items-baseline justify-between">
                          <span className="text-2xl font-extrabold text-cyan-950 font-heading tabular-nums">
                            {presentationMetrics.counts.posterAllotted}
                          </span>
                          <span className="text-[10px] font-medium text-cyan-700">
                            Allocated
                          </span>
                        </div>
                      </button>

                      {/* Card 6: E-Poster Allotted */}
                      <button
                        type="button"
                        aria-pressed={presentationDashboardFilter === 'eposter_allotted'}
                        onClick={() => handleSelectPresentationCardFilter('eposter_allotted')}
                        className={`p-3 rounded-xl border backdrop-blur-sm text-left transition-all cursor-pointer flex flex-col justify-between min-h-[90px] bg-gradient-to-br from-fuchsia-50/90 via-white/80 to-pink-50/80 ${
                          presentationDashboardFilter === 'eposter_allotted'
                            ? 'border-fuchsia-500 ring-2 ring-fuchsia-500/25 shadow-sm'
                            : 'border-fuchsia-200/80 hover:border-fuchsia-300 hover:shadow-xs'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 w-full">
                          <span className="text-[11px] font-semibold text-slate-700 leading-tight">
                            E-Poster Allotted
                          </span>
                          <div className="w-7 h-7 rounded-lg bg-fuchsia-100/90 text-fuchsia-700 flex items-center justify-center shrink-0">
                            <Monitor className="w-3.5 h-3.5" />
                          </div>
                        </div>
                        <div className="pt-2 flex items-baseline justify-between">
                          <span className="text-2xl font-extrabold text-fuchsia-950 font-heading tabular-nums">
                            {presentationMetrics.counts.eposterAllotted}
                          </span>
                          <span className="text-[10px] font-medium text-fuchsia-700">
                            Allocated
                          </span>
                        </div>
                      </button>
                    </div>

                    {/* Compact Abstract Pipeline & Review Outcome Strip */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-0.5">
                      <button
                        type="button"
                        aria-pressed={presentationDashboardFilter === 'not_submitted'}
                        onClick={() => handleSelectPendingSubFilter('not_submitted')}
                        className={`px-3 py-2 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between ${
                          presentationDashboardFilter === 'not_submitted'
                            ? 'bg-amber-600 text-white border-amber-700 shadow-xs'
                            : 'bg-slate-50/90 hover:bg-amber-50/70 text-slate-800 border-slate-200/90'
                        }`}
                      >
                        <span className="text-[11px] font-semibold">Abstracts Not Submitted</span>
                        <span className="text-sm font-extrabold font-heading tabular-nums">
                          {presentationMetrics.counts.notSubmitted}
                        </span>
                      </button>

                      <button
                        type="button"
                        aria-pressed={presentationDashboardFilter === 'awaiting_decision'}
                        onClick={() => handleSelectPendingSubFilter('awaiting_decision')}
                        className={`px-3 py-2 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between ${
                          presentationDashboardFilter === 'awaiting_decision'
                            ? 'bg-amber-600 text-white border-amber-700 shadow-xs'
                            : 'bg-slate-50/90 hover:bg-amber-50/70 text-slate-800 border-slate-200/90'
                        }`}
                      >
                        <span className="text-[11px] font-semibold">Awaiting Acceptance</span>
                        <span className="text-sm font-extrabold font-heading tabular-nums">
                          {presentationMetrics.counts.awaitingAcceptanceDecision}
                        </span>
                      </button>

                      <button
                        type="button"
                        aria-pressed={presentationDashboardFilter === 'accepted'}
                        onClick={() => handleSelectPresentationCardFilter('accepted')}
                        className={`px-3 py-2 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between ${
                          presentationDashboardFilter === 'accepted'
                            ? 'bg-emerald-600 text-white border-emerald-700 shadow-xs'
                            : 'bg-emerald-50/60 hover:bg-emerald-100/70 text-emerald-950 border-emerald-200/80'
                        }`}
                      >
                        <span className="text-[11px] font-semibold">Accepted Abstracts</span>
                        <span className="text-sm font-extrabold font-heading tabular-nums">
                          {presentationMetrics.counts.acceptedAbstracts}
                        </span>
                      </button>

                      <button
                        type="button"
                        aria-pressed={presentationDashboardFilter === 'rejected'}
                        onClick={() => handleSelectPresentationCardFilter('rejected')}
                        className={`px-3 py-2 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between ${
                          presentationDashboardFilter === 'rejected'
                            ? 'bg-rose-600 text-white border-rose-700 shadow-xs'
                            : 'bg-rose-50/60 hover:bg-rose-100/70 text-rose-950 border-rose-200/80'
                        }`}
                      >
                        <span className="text-[11px] font-semibold">Rejected Abstracts</span>
                        <span className="text-sm font-extrabold font-heading tabular-nums">
                          {presentationMetrics.counts.rejectedAbstracts}
                        </span>
                      </button>
                    </div>

                    {/* Expandable Pending Breakdown Strip */}
                    {showPendingBreakdown && (
                      <div className="pt-1 animate-in fade-in duration-150">
                        <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200/90 flex flex-col md:flex-row md:items-center justify-between gap-3">
                          <div className="space-y-0.5">
                            <div className="text-xs font-bold text-amber-950">
                              Abstracts Pending Breakdown
                            </div>
                            <p className="text-[11px] text-amber-800/90">
                              Click a sub-category below to filter either unsubmitted presentation registrants or submitted abstracts awaiting review decision.
                            </p>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 shrink-0">
                            <button
                              type="button"
                              aria-pressed={presentationDashboardFilter === 'not_submitted'}
                              onClick={() => handleSelectPendingSubFilter('not_submitted')}
                              className={`px-3 py-2 rounded-lg border text-left transition-all cursor-pointer flex items-center justify-between gap-3 ${
                                presentationDashboardFilter === 'not_submitted'
                                  ? 'bg-amber-600 text-white border-amber-700 shadow-xs'
                                  : 'bg-white hover:bg-amber-100/60 text-slate-800 border-amber-200'
                              }`}
                            >
                              <div>
                                <div className="text-[10px] font-semibold uppercase tracking-wide opacity-85">
                                  Not Submitted
                                </div>
                                <div className="text-base font-extrabold tabular-nums">
                                  {presentationMetrics.counts.notSubmitted}
                                </div>
                              </div>
                              <ChevronRight className="w-3.5 h-3.5 opacity-70" />
                            </button>

                            <button
                              type="button"
                              aria-pressed={presentationDashboardFilter === 'awaiting_decision'}
                              onClick={() => handleSelectPendingSubFilter('awaiting_decision')}
                              className={`px-3 py-2 rounded-lg border text-left transition-all cursor-pointer flex items-center justify-between gap-3 ${
                                presentationDashboardFilter === 'awaiting_decision'
                                  ? 'bg-amber-600 text-white border-amber-700 shadow-xs'
                                  : 'bg-white hover:bg-amber-100/60 text-slate-800 border-amber-200'
                              }`}
                            >
                              <div>
                                <div className="text-[10px] font-semibold uppercase tracking-wide opacity-85">
                                  Awaiting Acceptance Decision
                                </div>
                                <div className="text-base font-extrabold tabular-nums">
                                  {presentationMetrics.counts.awaitingAcceptanceDecision}
                                </div>
                              </div>
                              <ChevronRight className="w-3.5 h-3.5 opacity-70" />
                            </button>

                            <button
                              type="button"
                              aria-pressed={presentationDashboardFilter === 'pending_all'}
                              onClick={() => handleSelectPendingSubFilter('pending_all')}
                              className={`px-3 py-2 rounded-lg border text-left transition-all cursor-pointer flex items-center justify-between gap-3 ${
                                presentationDashboardFilter === 'pending_all'
                                  ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                                  : 'bg-white/90 hover:bg-slate-100 text-slate-900 border-amber-200'
                              }`}
                            >
                              <div>
                                <div className="text-[10px] font-semibold uppercase tracking-wide opacity-85">
                                  Total Pending
                                </div>
                                <div className="text-base font-extrabold tabular-nums">
                                  {presentationMetrics.counts.abstractsPendingTotal}
                                </div>
                              </div>
                              <ChevronRight className="w-3.5 h-3.5 opacity-70" />
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Suspected Duplicate Abstracts Data Integrity Panel */}
              {fullDuplicateAudit.totalAbstractIssues > 0 && (
                <div className="bg-amber-50/90 border border-amber-200 rounded-xl p-4 shadow-2xs space-y-2.5">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
                    <div className="flex items-start gap-2.5">
                      <div className="w-8 h-8 rounded-lg bg-amber-100 text-amber-800 flex items-center justify-center shrink-0 mt-0.5">
                        <AlertTriangle className="w-4 h-4" />
                      </div>
                      <div>
                        <h3 className="text-xs sm:text-sm font-bold text-amber-950">
                          Suspected Duplicate Abstracts Detected ({fullDuplicateAudit.totalAbstractIssues} Group{fullDuplicateAudit.totalAbstractIssues === 1 ? '' : 's'} · {fullDuplicateAudit.flaggedAbstractDocIds.size} Abstract{fullDuplicateAudit.flaggedAbstractDocIds.size === 1 ? '' : 's'})
                        </h3>
                        <p className="text-[11px] text-amber-900/85 mt-0.5 leading-relaxed">
                          Flags duplicate Abstract IDs, repeated titles, and identical or substantially similar abstract content (&ge;70% overlap). Distinct abstracts by the same author or collaborative papers sharing co-authors are never flagged.
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setShowFlaggedAbstractsOnly((prev) => !prev)}
                      className={`px-3 py-1.5 rounded-lg text-[11px] font-bold transition-colors cursor-pointer shrink-0 border ${
                        showFlaggedAbstractsOnly
                          ? 'bg-amber-700 text-white border-amber-800'
                          : 'bg-white text-amber-800 border-amber-300 hover:bg-amber-100/70'
                      }`}
                    >
                      {showFlaggedAbstractsOnly
                        ? 'Showing Flagged Abstracts · Clear'
                        : `Filter Flagged Abstracts (${fullDuplicateAudit.flaggedAbstractDocIds.size})`}
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {fullDuplicateAudit.allAbstractGroups.map((group) => (
                      <div
                        key={group.groupId}
                        className={`text-[11px] bg-white rounded-lg px-2.5 py-1.5 flex flex-wrap items-center gap-2 border ${
                          group.severity === 'critical'
                            ? 'border-red-200'
                            : 'border-amber-200'
                        }`}
                      >
                        <span
                          className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded ${
                            group.severity === 'critical'
                              ? 'bg-red-100 text-red-800'
                              : 'bg-amber-100 text-amber-900'
                          }`}
                        >
                          {group.label}
                        </span>
                        <span className="font-mono text-slate-700">
                          {group.records.map((a) => a.id).join(', ')}
                        </span>
                        <button
                          type="button"
                          onClick={() => setComparisonTarget({ kind: 'abstract', group })}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-900 hover:bg-slate-800 text-white text-[10px] font-bold cursor-pointer"
                        >
                          <Columns className="w-3 h-3" />
                          <span>Compare</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Filter and Search Bar */}
              <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-2xs flex flex-col lg:flex-row flex-wrap items-stretch lg:items-center gap-2">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="w-4 h-4 absolute left-3 top-2 text-slate-400" />
                  <input
                    type="text"
                    value={absSearchQuery}
                    onChange={(e) => setAbsSearchQuery(e.target.value)}
                    placeholder="Search by Abstract ID, Allocation ID, Title, Author, Email, or Institution..."
                    className="w-full text-xs pl-9 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-purple-500"
                  />
                </div>

                <select
                  aria-label="Filter by Scientific Track"
                  value={absTrackFilter}
                  onChange={(e) => setAbsTrackFilter(e.target.value)}
                  className="text-xs px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-purple-500 max-w-full lg:max-w-[205px]"
                >
                  <option value="all">All Tracks</option>
                  {SCIENTIFIC_TRACKS.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filter by Presentation Type"
                  value={absTypeFilter}
                  onChange={(e) => setAbsTypeFilter(e.target.value as AbstractTypeFilterValue)}
                  className="text-xs px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-purple-500"
                >
                  <option value="all">All Types</option>
                  <option value="oral">Oral</option>
                  <option value="poster">Poster</option>
                </select>

                <select
                  aria-label="Filter by Approval Status"
                  value={absStatusFilter}
                  onChange={(e) => setAbsStatusFilter(e.target.value)}
                  className="text-xs px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-purple-500"
                >
                  <option value="all">All Statuses</option>
                  <option value="pending">Pending Approval</option>
                  <option value="Submitted">Submitted</option>
                  <option value="Under Review">Under Review</option>
                  <option value="Accepted">Approved (Accepted)</option>
                  <option value="Rejected">Rejected</option>
                </select>

                <select
                  aria-label="Filter by Official Presentation Allocation"
                  value={absAllocationFilter}
                  onChange={(e) =>
                    setAbsAllocationFilter(e.target.value as AbsOfficialAllocationFilterValue)
                  }
                  className="text-xs px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-purple-500"
                >
                  <option value="all">Official Allocation: All</option>
                  <option value="allocated">Officially Allocated</option>
                  <option value="not_allocated">Not Allocated</option>
                  <option value="oral">Oral (AICONDD-OR)</option>
                  <option value="poster">Poster (AICONDD-POST)</option>
                  <option value="eposter">E-Poster (AICONDD-EPOST)</option>
                </select>

                <div
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border transition-colors ${
                    absPharmaQuestFilter === 'pharmaquest'
                      ? 'bg-purple-50 border-purple-400 ring-1 ring-purple-400/30'
                      : 'bg-purple-50/50 border-purple-200 hover:border-purple-300'
                  }`}
                >
                  <Trophy className="w-3.5 h-3.5 text-purple-600 shrink-0" />
                  <select
                    aria-label="Filter abstracts by PharmaQuest participation"
                    value={absPharmaQuestFilter}
                    onChange={(e) =>
                      setAbsPharmaQuestFilter(e.target.value as PharmaQuestFilterValue)
                    }
                    className="text-xs bg-transparent text-purple-900 font-semibold outline-none cursor-pointer pr-1"
                  >
                    <option value="all">PharmaQuest: All</option>
                    <option value="pharmaquest">PharmaQuest Only</option>
                  </select>
                </div>

                {(absSearchQuery ||
                  absStatusFilter !== 'all' ||
                  absTrackFilter !== 'all' ||
                  absTypeFilter !== 'all' ||
                  absPharmaQuestFilter !== 'all' ||
                  absInstitutionFilter !== 'all' ||
                  absAllocationFilter !== 'all' ||
                  presentationDashboardFilter !== 'all' ||
                  showFlaggedAbstractsOnly) && (
                  <button
                    type="button"
                    onClick={() => {
                      setAbsSearchQuery('');
                      setAbsStatusFilter('all');
                      setAbsTrackFilter('all');
                      setAbsTypeFilter('all');
                      setAbsPharmaQuestFilter('all');
                      setAbsInstitutionFilter('all');
                      setAbsAllocationFilter('all');
                      setPresentationDashboardFilter('all');
                      setShowPendingBreakdown(false);
                      setShowFlaggedAbstractsOnly(false);
                    }}
                    className="px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer inline-flex items-center justify-center gap-1"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset</span>
                  </button>
                )}
              </div>

              {/* Conditional View: Registration-Inclusive Roster (for Registered / Not Submitted / Pending All) OR Standard Paginated Abstracts Table */}
              {isRegistrationRosterFilterActive ? (
                <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
                  <div className="px-4 py-2.5 bg-slate-50/90 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-700">
                      Showing {filteredPresentationRosterRows.length} matching presentation{' '}
                      {filteredPresentationRosterRows.length === 1 ? 'participant' : 'participants'} ({activeDashboardFilterLabel[presentationDashboardFilter]})
                    </span>
                    <button
                      type="button"
                      onClick={handleClearPresentationFilter}
                      className="text-purple-700 hover:text-purple-900 font-semibold hover:underline cursor-pointer"
                    >
                      Show All Abstracts Table
                    </button>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-600 uppercase font-bold text-[10px] tracking-wider border-b border-slate-200">
                        <tr>
                          <th className="p-3.5">Registration ID</th>
                          <th className="p-3.5">Participant</th>
                          <th className="p-3.5">Registration Opt-In</th>
                          <th className="p-3.5">Payment Status</th>
                          <th className="p-3.5">Abstract Status</th>
                          <th className="p-3.5">Allotted Format</th>
                          <th className="p-3.5 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {loadingData ? (
                          <tr>
                            <td colSpan={7} className="p-8 text-center text-slate-400">
                              Loading presentation participants...
                            </td>
                          </tr>
                        ) : filteredPresentationRosterRows.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="p-8 text-center text-slate-400">
                              No participants match the selected presentation filter.
                            </td>
                          </tr>
                        ) : (
                          filteredPresentationRosterRows.map(({ reg, linkedAbs }) => (
                            <tr key={reg.id} className="hover:bg-slate-50/80 transition-colors">
                              <td className="p-3.5 whitespace-nowrap min-w-[140px] font-mono font-bold text-purple-700">
                                {reg.registrationId || reg.id}
                              </td>
                              <td className="p-3.5 min-w-[260px]">
                                <div className="font-bold text-slate-900">{formatParticipantDisplayName(reg)}</div>
                                <div className="text-[11px] text-slate-600 break-all">
                                  {reg.email}
                                </div>
                                <div className="text-[11px] text-slate-500 leading-snug">
                                  {reg.institution}
                                </div>
                                <div className="mt-0.5 text-[10px] font-semibold text-slate-600">
                                  {formatInstitutionCategoryLabel(reg.institutionCategory)}
                                </div>
                              </td>
                              <td className="p-3.5 whitespace-nowrap text-slate-700">
                                <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[11px] font-medium border border-slate-200">
                                  {formatRegistrationPresentationPlan(reg)}
                                </span>
                              </td>
                              <td className="p-3.5 whitespace-nowrap">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                    reg.paymentStatus === 'Verified'
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : reg.paymentStatus === 'Rejected'
                                      ? 'bg-red-100 text-red-800'
                                      : 'bg-amber-100 text-amber-800'
                                  }`}
                                >
                                  {reg.paymentStatus}
                                </span>
                              </td>
                              <td className="p-3.5 min-w-[250px] max-w-[360px]">
                                {linkedAbs ? (
                                  <div className="space-y-1">
                                    <div className="flex items-center gap-1.5">
                                      <span className="font-mono font-bold text-purple-700 text-[11px]">
                                        {linkedAbs.id}
                                      </span>
                                      <span
                                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                          linkedAbs.status === 'Accepted'
                                            ? 'bg-emerald-100 text-emerald-800'
                                            : linkedAbs.status === 'Rejected'
                                            ? 'bg-red-100 text-red-800'
                                            : linkedAbs.status === 'Under Review'
                                            ? 'bg-blue-100 text-blue-800'
                                            : 'bg-amber-100 text-amber-800'
                                        }`}
                                      >
                                        {linkedAbs.status}
                                      </span>
                                    </div>
                                    <div className="text-[11px] text-slate-600 leading-snug">
                                      {linkedAbs.title}
                                    </div>
                                  </div>
                                ) : (
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-amber-100 text-amber-800">
                                    Not Submitted
                                  </span>
                                )}
                              </td>
                              <td className="p-3.5 whitespace-nowrap">
                                {linkedAbs ? (
                                  linkedAbs.allottedPresentationFormat ? (
                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-purple-100 text-purple-800 border border-purple-200">
                                      {linkedAbs.allottedPresentationFormat}
                                    </span>
                                  ) : (
                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                                      Pending Allocation
                                    </span>
                                  )
                                ) : (
                                  <span className="text-slate-400 text-[11px]">—</span>
                                )}
                              </td>
                              <td className="p-3.5 text-right whitespace-nowrap space-x-1.5">
                                {linkedAbs ? (
                                  <button
                                    type="button"
                                    onClick={() => openAbstractReviewModal(linkedAbs)}
                                    className="px-2.5 py-1 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-semibold rounded-md text-[11px] cursor-pointer"
                                  >
                                    Review Abstract
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedReg(reg);
                                      setActionRemarks(reg.adminRemarks || '');
                                    }}
                                    className="px-2.5 py-1 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-semibold rounded-md text-[11px] cursor-pointer"
                                  >
                                    View Reg
                                  </button>
                                )}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                /* Abstracts Table Card: Bulk Bar + Single Scroll Container (Sticky Header & Approval Col) + Pagination */
                <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
                  <TableBulkActionBar
                    totalFilteredCount={filteredAbstracts.length}
                    pageItemCount={paginatedAbstracts.length}
                    allOnPageSelected={allAbsOnPageSelected}
                    someOnPageSelected={someAbsOnPageSelected}
                    selectedCount={selectedAbsIds.size}
                    eligibleSelectedCount={eligibleSelectedAbsCount}
                    onToggleSelectAllPage={toggleSelectAllAbsOnPage}
                    onClearSelection={() => setSelectedAbsIds(new Set())}
                    onBulkReject={() => openBulkAbstractConfirm('reject')}
                    pageSize={absPageSize}
                    onPageSizeChange={setAbsPageSize}
                    disabled={processingAction || bulkProcessing}
                    itemNoun="abstracts"
                  />

                  <div className="overflow-x-auto overflow-y-auto max-h-[68vh] relative">
                    <table className="w-full text-left text-xs border-separate border-spacing-0">
                      <thead className="text-slate-600 uppercase font-bold text-[10px] tracking-wider whitespace-nowrap">
                        <tr>
                          <th className="sticky top-0 z-20 bg-slate-50 border-b border-slate-200 px-2.5 py-2.5 w-10 text-center">
                            <input
                              type="checkbox"
                              checked={paginatedAbstracts.length > 0 && allAbsOnPageSelected}
                              ref={(el) => {
                                if (el) el.indeterminate = !allAbsOnPageSelected && someAbsOnPageSelected;
                              }}
                              onChange={toggleSelectAllAbsOnPage}
                              disabled={paginatedAbstracts.length === 0 || processingAction || bulkProcessing}
                              aria-label="Select all abstracts on current page"
                              className="w-3.5 h-3.5 rounded border-slate-300 text-purple-600 focus:ring-purple-500 accent-purple-600 cursor-pointer disabled:opacity-40 align-middle"
                            />
                          </th>
                          <th className="sticky top-0 z-20 bg-slate-50 border-b border-slate-200 px-2.5 py-2.5">
                            Abstract ID
                          </th>
                          <th className="sticky top-0 z-20 bg-slate-50 border-b border-slate-200 px-2.5 py-2.5">
                            Title
                          </th>
                          <th className="sticky top-0 z-20 bg-slate-50 border-b border-slate-200 px-2.5 py-2.5">
                            Presenting Author
                          </th>
                          <th className="sticky top-0 z-20 bg-slate-50 border-b border-slate-200 px-2.5 py-2.5">
                            Institution
                          </th>
                          <th className="sticky top-0 z-20 bg-slate-50 border-b border-slate-200 px-2.5 py-2.5">
                            Track
                          </th>
                          <th className="sticky top-0 z-20 bg-slate-50 border-b border-slate-200 px-2.5 py-2.5">
                            Type
                          </th>
                          <th className="sticky top-0 z-20 bg-slate-50 border-b border-slate-200 px-2.5 py-2.5">
                            Status
                          </th>
                          <th className="sticky top-0 z-20 bg-slate-50 border-b border-slate-200 px-2.5 py-2.5">
                            Record
                          </th>
                          <th className="sticky top-0 right-0 z-30 bg-[#F5F3FF] text-purple-950 border-b border-purple-200 border-l border-purple-200/80 shadow-[-6px_0_12px_-6px_rgba(15,23,42,0.12)] px-3 py-2.5 w-[216px] min-w-[216px]">
                            <div className="inline-flex items-center gap-1.5">
                              <span>Approval</span>
                              <span
                                title="Abstract approval is strictly independent from Registration payment approval. Sticky column remains visible during horizontal scroll."
                                className="text-purple-500 hover:text-purple-700 cursor-help inline-flex"
                              >
                                <Info className="w-3.5 h-3.5" />
                              </span>
                            </div>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {loadingData ? (
                          <tr>
                            <td colSpan={10} className="p-8 text-center text-slate-400 border-b border-slate-100">
                              Loading abstracts...
                            </td>
                          </tr>
                        ) : paginatedAbstracts.length === 0 ? (
                          <tr>
                            <td colSpan={10} className="p-8 text-center text-slate-400 border-b border-slate-100">
                              No matching abstracts found.
                            </td>
                          </tr>
                        ) : (
                          paginatedAbstracts.map((abs) => {
                            const author = abs.presentingAuthor || {};
                            const linkedReg = getLinkedRegistrationForAbstract(abs);
                            const paymentStatus = linkedReg?.paymentStatus;
                            const isPharmaQuestAbs = isPharmaQuestRegistration(linkedReg);
                            const canonicalTrackId = resolveCanonicalTrackId(abs.trackId);
                            const canonicalTrack = CANONICAL_CONFERENCE_TRACKS.find(
                              (t) => t.id === canonicalTrackId
                            );
                            const trackFullTitle =
                              canonicalTrack?.fullTitle ||
                              SCIENTIFIC_TRACKS.find((t) => t.id === abs.trackId)?.title ||
                              abs.trackId;
                            const trackShortLabel = canonicalTrack?.shortLabel || trackFullTitle;
                            const presentationCategory = classifyAbstractPresentationType(abs);
                            const institutionText =
                              author.affiliation ||
                              author.institution ||
                              linkedReg?.institution ||
                              '—';
                            const isSelected = selectedAbsIds.has(abs.id);
                            const rowBgClass = isSelected
                              ? 'bg-purple-50/60 hover:bg-purple-50/90'
                              : 'bg-white hover:bg-slate-50/90';
                            const stickyCellBgClass = isSelected
                              ? 'bg-[#FAF5FF] group-hover:bg-[#F5EDFF]'
                              : 'bg-white group-hover:bg-[#F8FAFC]';

                            return (
                              <tr key={abs.id} className={`group transition-colors align-top ${rowBgClass}`}>
                                {/* Selection Checkbox */}
                                <td className="px-2.5 py-2 border-b border-slate-100 text-center w-10">
                                  <input
                                    type="checkbox"
                                    checked={isSelected}
                                    onChange={() => toggleSelectAbsRow(abs.id)}
                                    disabled={processingAction || bulkProcessing}
                                    aria-label={`Select abstract ${abs.id}`}
                                    className="w-3.5 h-3.5 mt-0.5 rounded border-slate-300 text-purple-600 focus:ring-purple-500 accent-purple-600 cursor-pointer disabled:opacity-40"
                                  />
                                </td>

                                {/* Abstract ID + Linked Registration & Category Badges */}
                                <td className="px-2.5 py-2 border-b border-slate-100 whitespace-nowrap min-w-[140px]">
                                  <div>
                                    <span className="font-mono font-bold text-[11px] text-purple-700 bg-purple-50 px-1.5 py-0.5 rounded-md border border-purple-200">
                                      {abs.id}
                                    </span>
                                  </div>
                                  <div className="text-[10px] font-mono text-slate-500 mt-1 flex items-center gap-1">
                                    <span>{abs.registrationId}</span>
                                    {paymentStatus && (
                                      <span
                                        title={`Linked registration payment status (informational): ${paymentStatus}`}
                                        className={`font-sans px-1 py-0.5 rounded text-[8.5px] font-bold uppercase leading-none ${
                                          paymentStatus === 'Verified'
                                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                            : paymentStatus === 'Rejected'
                                            ? 'bg-red-50 text-red-700 border border-red-200'
                                            : 'bg-amber-50 text-amber-700 border border-amber-200'
                                        }`}
                                      >
                                        {paymentStatus === 'Verified'
                                          ? 'Paid'
                                          : paymentStatus === 'Rejected'
                                          ? 'Pay Rej'
                                          : 'Pay Pend'}
                                      </span>
                                    )}
                                  </div>
                                  <div className="mt-1 flex flex-wrap items-center gap-1">
                                    <span
                                      className={`text-[9px] font-semibold px-1.5 py-0.5 rounded border leading-none ${
                                        normalizeInstitutionCategory(linkedReg?.institutionCategory) === 'internal'
                                          ? 'bg-purple-50 text-purple-700 border-purple-200'
                                          : normalizeInstitutionCategory(linkedReg?.institutionCategory) === 'external'
                                          ? 'bg-cyan-50 text-cyan-800 border-cyan-200'
                                          : 'bg-amber-50 text-amber-700 border-amber-200'
                                      }`}
                                      title="Institution category sourced strictly from linked registration"
                                    >
                                      {formatInstitutionCategoryLabel(linkedReg?.institutionCategory)}
                                    </span>
                                    {isPharmaQuestAbs && (
                                      <span
                                        title="Linked participant registered for PharmaQuest 2027"
                                        className="inline-flex items-center gap-0.5 text-[9px] font-bold px-1.5 py-0.5 rounded border leading-none bg-violet-50 text-violet-800 border-violet-200"
                                      >
                                        <Trophy className="w-2.5 h-2.5 shrink-0" />
                                        <span>PQ</span>
                                      </span>
                                    )}
                                  </div>
                                </td>

                                {/* Title (Compact 2-line with full hover & click to Review) */}
                                <td className="px-2.5 py-2 border-b border-slate-100 min-w-[225px] max-w-[300px]">
                                  <button
                                    type="button"
                                    onClick={() => openAbstractReviewModal(abs)}
                                    title={abs.title}
                                    className="text-left font-semibold text-slate-900 hover:text-purple-800 leading-snug line-clamp-2 cursor-pointer transition-colors"
                                  >
                                    {abs.title}
                                  </button>
                                  {(() => {
                                    const absFlags =
                                      fullDuplicateAudit.abstractFlagsByDocId.get(abs.id) || [];
                                    if (absFlags.length === 0) return null;
                                    return (
                                      <div className="mt-1 flex flex-wrap gap-1">
                                        {absFlags.map((flagGroup) => (
                                          <button
                                            key={flagGroup.groupId}
                                            type="button"
                                            onClick={() =>
                                              setComparisonTarget({
                                                kind: 'abstract',
                                                group: flagGroup,
                                              })
                                            }
                                            title="Click to compare suspected duplicate abstracts side by side"
                                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold border cursor-pointer leading-none ${
                                              flagGroup.severity === 'critical'
                                                ? 'bg-red-100 text-red-800 border-red-300 hover:bg-red-200'
                                                : 'bg-amber-100 text-amber-900 border-amber-300 hover:bg-amber-200'
                                            }`}
                                          >
                                            <Columns className="w-2.5 h-2.5 shrink-0" />
                                            <span>{flagGroup.label}</span>
                                          </button>
                                        ))}
                                      </div>
                                    );
                                  })()}
                                </td>

                                {/* Presenting Author */}
                                <td className="px-2.5 py-2 border-b border-slate-100 min-w-[165px] max-w-[205px]">
                                  <div
                                    className="font-bold text-slate-900 leading-tight truncate"
                                    title={author.fullName || author.name || ''}
                                  >
                                    {author.fullName || author.name || '—'}
                                  </div>
                                  <div
                                    className="text-[10.5px] text-slate-500 truncate mt-0.5"
                                    title={author.email || ''}
                                  >
                                    {author.email || '—'}
                                  </div>
                                </td>

                                {/* Institution */}
                                <td className="px-2.5 py-2 border-b border-slate-100 min-w-[155px] max-w-[210px]">
                                  <div
                                    className="text-[11px] text-slate-700 leading-snug line-clamp-2"
                                    title={institutionText}
                                  >
                                    {institutionText}
                                  </div>
                                </td>

                                {/* Track */}
                                <td className="px-2.5 py-2 border-b border-slate-100 whitespace-nowrap">
                                  <span
                                    title={trackFullTitle}
                                    className="inline-flex items-center px-2 py-0.5 rounded-md text-[10.5px] font-semibold bg-indigo-50 text-indigo-800 border border-indigo-200/80"
                                  >
                                    {trackShortLabel}
                                  </span>
                                </td>

                                {/* Type (Participant Preference + Official Presentation Allocation ID) */}
                                <td className="px-2.5 py-2 border-b border-slate-100 whitespace-nowrap">
                                  <div className="space-y-1">
                                    <span
                                      title={`Participant Submitted Preference (Read-Only): ${abs.presentationPreference || abs.presentationType || 'None'}`}
                                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-semibold border ${
                                        presentationCategory === 'oral'
                                          ? 'bg-sky-50 text-sky-800 border-sky-200'
                                          : presentationCategory === 'poster'
                                          ? 'bg-purple-50 text-purple-800 border-purple-200'
                                          : 'bg-slate-50 text-slate-600 border-slate-200'
                                      }`}
                                    >
                                      {presentationCategory === 'oral' ? (
                                        <Mic className="w-3 h-3 shrink-0" />
                                      ) : presentationCategory === 'poster' ? (
                                        <Presentation className="w-3 h-3 shrink-0" />
                                      ) : null}
                                      <span>
                                        Pref:{' '}
                                        {presentationCategory === 'oral'
                                          ? 'Oral'
                                          : presentationCategory === 'poster'
                                          ? 'Poster'
                                          : abs.presentationPreference || abs.presentationType || 'None'}
                                      </span>
                                    </span>
                                    <div>
                                      {isAbstractOfficiallyAllocated(abs) ? (
                                        <div className="space-y-0.5">
                                          <div className="flex items-center gap-1 flex-wrap">
                                            <span className="inline-block px-1.5 py-0.5 rounded font-mono text-[9.5px] font-bold bg-indigo-50 text-indigo-900 border border-indigo-200">
                                              {abs.presentationAllocationId}
                                            </span>
                                            {(() => {
                                              const { accComm } = resolveAbstractEmailView(
                                                abs,
                                                emailLogMap
                                              );
                                              return (
                                                <span
                                                  className={`inline-block px-1 py-0.5 rounded text-[8.5px] font-bold uppercase ${
                                                    accComm.emailStatus === 'Email Sent'
                                                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                                      : accComm.emailStatus === 'Already Sent'
                                                      ? 'bg-sky-50 text-sky-700 border border-sky-200'
                                                      : accComm.emailStatus === 'Duplicate Suppressed'
                                                      ? 'bg-orange-50 text-orange-700 border border-orange-200'
                                                      : accComm.emailStatus === 'Email Failed'
                                                      ? 'bg-red-50 text-red-700 border border-red-200'
                                                      : accComm.emailStatus === 'Not Sent'
                                                      ? 'bg-slate-50 text-slate-500 border border-slate-200'
                                                      : 'bg-amber-50 text-amber-700 border border-amber-200'
                                                  }`}
                                                  title={
                                                    accComm.errorText ||
                                                    `Consolidated Acceptance + Allocation Email: ${accComm.emailStatus} (${accComm.pdfStatus})`
                                                  }
                                                >
                                                  {accComm.emailStatus === 'Email Sent'
                                                    ? 'Mail Sent'
                                                    : accComm.emailStatus === 'Already Sent'
                                                    ? 'Already Sent'
                                                    : accComm.emailStatus === 'Duplicate Suppressed'
                                                    ? 'Suppressed'
                                                    : accComm.emailStatus === 'Email Failed'
                                                    ? 'Mail Failed'
                                                    : accComm.emailStatus === 'Not Sent'
                                                    ? 'Not Sent'
                                                    : 'Mail Pend'}
                                                </span>
                                              );
                                            })()}
                                          </div>
                                          <div className="text-[9.5px] font-semibold text-purple-800">
                                            {getOfficialAllocationCategory(abs)}
                                          </div>
                                        </div>
                                      ) : abs.status === 'Rejected' ? (
                                        <span className="inline-block px-1.5 py-0.5 rounded text-[9px] font-semibold bg-red-50 text-red-700 border border-red-200/80">
                                          No Allocation
                                        </span>
                                      ) : (
                                        <span className="inline-block px-1.5 py-0.5 rounded text-[9px] font-semibold bg-amber-50 text-amber-700 border border-amber-200/80">
                                          Not Allocated
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </td>

                                {/* Status + Email Delivery Badges */}
                                <td className="px-2.5 py-2 border-b border-slate-100 whitespace-nowrap min-w-[165px]">
                                  <span
                                    className={`px-2 py-0.5 rounded-full text-[9.5px] font-bold uppercase ${
                                      abs.status === 'Accepted'
                                        ? 'bg-emerald-100 text-emerald-800'
                                        : abs.status === 'Rejected'
                                        ? 'bg-red-100 text-red-800'
                                        : abs.status === 'Under Review'
                                        ? 'bg-blue-100 text-blue-800'
                                        : 'bg-amber-100 text-amber-800'
                                    }`}
                                  >
                                    {abs.status}
                                  </span>
                                  {(() => {
                                    const absView = resolveAbstractEmailView(abs, emailLogMap);
                                    const {
                                      subEventId: subId,
                                      accEventId: accId,
                                      accLog,
                                      subStatus,
                                      subError,
                                      accComm,
                                    } = absView;

                                    return (
                                      <div className="mt-1 flex flex-wrap items-center gap-1 text-[9px]">
                                        <span
                                          className={`px-1.5 py-0.5 rounded font-semibold ${
                                            subStatus === 'Sent'
                                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                              : subStatus === 'Already Sent'
                                              ? 'bg-sky-50 text-sky-700 border border-sky-200'
                                              : subStatus === 'Duplicate Suppressed'
                                              ? 'bg-orange-50 text-orange-700 border border-orange-200'
                                              : subStatus === 'Failed'
                                              ? 'bg-red-50 text-red-700 border border-red-200'
                                              : subStatus === 'Pending'
                                              ? 'bg-amber-50 text-amber-700 border border-amber-200'
                                              : 'bg-slate-50 text-slate-400 border border-slate-200'
                                          }`}
                                          title={subError || `Abstract Submission Email: ${subStatus}`}
                                        >
                                          Sub: {subStatus}
                                        </span>
                                        {subStatus === 'Failed' && (
                                          <button
                                            type="button"
                                            disabled={retryingEmailEventId === subId}
                                            onClick={() =>
                                              handleRetryOrSendEmail({
                                                eventId: subId,
                                                eventType: 'abstract_confirmation',
                                                registration: linkedReg,
                                                abstract: abs,
                                              })
                                            }
                                            className="px-1.5 py-0.5 rounded bg-red-600 hover:bg-red-700 text-white font-bold cursor-pointer disabled:opacity-50"
                                          >
                                            {retryingEmailEventId === subId ? '...' : 'Retry'}
                                          </button>
                                        )}
                                        {(abs.status === 'Accepted' || accLog) && (
                                          <>
                                            <span
                                              className={`px-1.5 py-0.5 rounded font-semibold ${
                                                accComm.pdfStatus === 'PDF Generated'
                                                  ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                                                  : accComm.pdfStatus === 'PDF Failed'
                                                  ? 'bg-red-50 text-red-700 border border-red-200'
                                                  : 'bg-amber-50 text-amber-700 border border-amber-200'
                                              }`}
                                              title={
                                                abs.acceptancePdfFilename ||
                                                `Consolidated Acceptance PDF: ${accComm.pdfStatus}`
                                              }
                                            >
                                              {accComm.pdfStatus}
                                            </span>
                                            <span
                                              className={`px-1.5 py-0.5 rounded font-semibold ${
                                                accComm.emailStatus === 'Email Sent'
                                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                                  : accComm.emailStatus === 'Already Sent'
                                                  ? 'bg-sky-50 text-sky-700 border border-sky-200'
                                                  : accComm.emailStatus === 'Duplicate Suppressed'
                                                  ? 'bg-orange-50 text-orange-700 border border-orange-200'
                                                  : accComm.emailStatus === 'Email Failed'
                                                  ? 'bg-red-50 text-red-700 border border-red-200'
                                                  : accComm.emailStatus === 'Pending'
                                                  ? 'bg-amber-50 text-amber-700 border border-amber-200'
                                                  : 'bg-slate-50 text-slate-400 border border-slate-200'
                                              }`}
                                              title={
                                                accComm.errorText ||
                                                `Consolidated Acceptance Email: ${accComm.emailStatus}`
                                              }
                                            >
                                              {accComm.emailStatus}
                                            </span>
                                            {accComm.retryAvailable && (
                                              <span className="px-1 py-0.5 rounded font-bold bg-amber-100 text-amber-800 border border-amber-300">
                                                Retry Available
                                              </span>
                                            )}
                                            {accComm.emailStatus !== 'Email Sent' &&
                                              accComm.emailStatus !== 'Already Sent' &&
                                              accComm.emailStatus !== 'Duplicate Suppressed' &&
                                              (accComm.emailStatus === 'Email Failed' ||
                                                accComm.pdfStatus === 'PDF Failed' ||
                                                abs.status === 'Accepted') && (
                                              <button
                                                type="button"
                                                disabled={retryingEmailEventId === accId}
                                                onClick={() =>
                                                  handleRetryOrSendEmail({
                                                    eventId: accId,
                                                    eventType: 'abstract_acceptance',
                                                    registration: linkedReg,
                                                    abstract: abs,
                                                  })
                                                }
                                                className="px-1.5 py-0.5 rounded bg-purple-600 hover:bg-purple-700 text-white font-bold cursor-pointer disabled:opacity-50"
                                                title={
                                                  accComm.retryAvailable
                                                    ? 'Retry consolidated acceptance PDF & email dispatch'
                                                    : 'Send consolidated acceptance PDF & email'
                                                }
                                              >
                                                {retryingEmailEventId === accId
                                                  ? '...'
                                                  : accComm.emailStatus === 'Email Failed' ||
                                                    accComm.pdfStatus === 'PDF Failed'
                                                  ? 'Retry'
                                                  : 'Send'}
                                              </button>
                                            )}
                                          </>
                                        )}
                                      </div>
                                    );
                                  })()}
                                </td>

                                {/* Record Type (Live / Test) */}
                                <td className="px-2.5 py-2 border-b border-slate-100 whitespace-nowrap">
                                  <button
                                    type="button"
                                    onClick={() => toggleRecordType('abstractSubmissions', abs.id, abs.recordType)}
                                    className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono font-bold cursor-pointer ${
                                      abs.recordType === 'test'
                                        ? 'bg-amber-100 text-amber-800 hover:bg-amber-200'
                                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                                    }`}
                                    title="Click to toggle Test/Live tag"
                                  >
                                    {(abs.recordType || 'live').toUpperCase()}
                                  </button>
                                </td>

                                {/* Sticky Right Approval Column */}
                                <td
                                  className={`sticky right-0 z-10 px-3 py-2 border-b border-slate-100 border-l border-purple-200/70 shadow-[-6px_0_12px_-6px_rgba(15,23,42,0.12)] whitespace-nowrap w-[216px] min-w-[216px] transition-colors ${stickyCellBgClass}`}
                                >
                                  <div className="space-y-1.5">
                                    {/* Primary Individual Approve & Allocate / Reject / Approved Allocation Display */}
                                    <div className="flex items-center gap-1.5">
                                      {abs.status === 'Accepted' ? (
                                        <div className="flex-1 space-y-1">
                                          <span className="w-full inline-flex items-center justify-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold text-[11px]">
                                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                            <span>Approved</span>
                                          </span>
                                          {isAbstractOfficiallyAllocated(abs) ? (
                                            <div className="px-2 py-1 rounded-md bg-indigo-50/90 border border-indigo-200 text-[9.5px] leading-tight">
                                              <div className="font-mono font-bold text-indigo-950 truncate">
                                                {abs.presentationAllocationId}
                                              </div>
                                              <div className="font-semibold text-purple-800 truncate">
                                                {getOfficialAllocationCategory(abs)}
                                              </div>
                                            </div>
                                          ) : abs.allottedPresentationFormat ? (
                                            <div className="px-2 py-0.5 rounded bg-purple-50 border border-purple-200 text-[9.5px] font-semibold text-purple-800 truncate text-center">
                                              {abs.allottedPresentationFormat}
                                            </div>
                                          ) : null}
                                        </div>
                                      ) : abs.status === 'Rejected' ? (
                                        <span className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-lg bg-red-50 text-red-700 border border-red-200 font-bold text-[10.5px]">
                                          <XCircle className="w-3.5 h-3.5 text-red-600" />
                                          <span>Rejected</span>
                                        </span>
                                      ) : (
                                        <>
                                          <button
                                            type="button"
                                            onClick={() => openAbstractReviewModal(abs)}
                                            disabled={processingAction || bulkProcessing}
                                            className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 font-semibold text-[10.5px] cursor-pointer disabled:opacity-50 transition-colors"
                                            title="Review abstract, select Presentation Category, and Approve & Allocate Presentation ID"
                                          >
                                            <Check className="w-3.5 h-3.5 text-emerald-600 stroke-[2.5] shrink-0" />
                                            <span>Approve &amp; Allocate</span>
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => handleQuickAbstractDecision(abs, 'Rejected')}
                                            disabled={processingAction || bulkProcessing}
                                            className="inline-flex items-center justify-center gap-1 px-2 py-1 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 border border-red-300 font-semibold text-[10.5px] cursor-pointer disabled:opacity-50 transition-colors"
                                            title="Reject abstract"
                                          >
                                            <X className="w-3.5 h-3.5 text-red-600 stroke-[2.5] shrink-0" />
                                            <span>Reject</span>
                                          </button>
                                        </>
                                      )}
                                    </div>

                                    {/* Preserved Secondary Review, Document & Delete Actions */}
                                    <div className="flex items-center justify-between gap-1 pt-0.5">
                                      <div className="flex items-center gap-1">
                                        <button
                                          type="button"
                                          onClick={() =>
                                            openPdfPreview({
                                              title: 'Abstract Submission Acknowledgement PDF',
                                              subtitle: `${abs.id} · ${abs.presentingAuthor?.fullName || abs.presentingAuthor?.name || ''}`,
                                              build: () => createAbstractSubmissionAckPreviewUrl(abs, linkedReg),
                                              onDownload: () => generateSubmissionReceiptPDF(abs, linkedReg),
                                            })
                                          }
                                          className="px-1.5 py-0.5 bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 font-semibold rounded text-[10px] cursor-pointer inline-flex items-center gap-0.5"
                                          title="Preview Abstract Submission Acknowledgement PDF"
                                        >
                                          <FileText className="w-3 h-3" />
                                          <span>Ack</span>
                                        </button>

                                        {abs.status === 'Accepted' && (
                                          <>
                                            <button
                                              type="button"
                                              onClick={() =>
                                                openPdfPreview({
                                                  title: 'Consolidated Abstract Acceptance & Presentation Allocation PDF',
                                                  subtitle: `${abs.id}${abs.presentationAllocationId ? ` · ${abs.presentationAllocationId}` : ''} · ${abs.presentingAuthor?.fullName || abs.presentingAuthor?.name || ''}`,
                                                  build: () => createAbstractAcceptanceLetterPreviewUrl(abs, linkedReg),
                                                  onDownload: () => generateAcceptanceLetterPDF(abs, linkedReg),
                                                })
                                              }
                                              className="px-1.5 py-0.5 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded text-[10px] cursor-pointer inline-flex items-center gap-0.5"
                                              title="Preview Acceptance PDF"
                                            >
                                              <Award className="w-3 h-3" />
                                              <span>Acceptance PDF</span>
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => generateAcceptanceLetterPDF(abs, linkedReg)}
                                              className="p-0.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded cursor-pointer inline-flex items-center"
                                              title="Download Acceptance PDF"
                                            >
                                              <Download className="w-3 h-3" />
                                            </button>
                                          </>
                                        )}
                                      </div>

                                      <div className="flex items-center gap-0.5">
                                        <button
                                          type="button"
                                          onClick={() => openAbstractReviewModal(abs)}
                                          className="px-1.5 py-0.5 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-semibold rounded text-[10px] cursor-pointer"
                                          title="Open abstract review modal"
                                        >
                                          Review
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setAbsToDelete(abs)}
                                          className="p-0.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded cursor-pointer inline-flex items-center"
                                          title="Delete Abstract (Unlinks Registration)"
                                        >
                                          <Trash2 className="w-3 h-3" />
                                        </button>
                                      </div>
                                    </div>
                                  </div>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>

                  <TablePaginationBar
                    currentPage={safeAbsPage}
                    totalPages={absTotalPages}
                    pageSize={absPageSize}
                    totalItems={filteredAbstracts.length}
                    itemLabel="abstracts"
                    onPageChange={setAbsPage}
                  />
                </div>
              )}
            </div>
          )}

          {/* ================================================================= */}
          {/* MODULE 4: PARTICIPANT SEARCH (UNIFIED LOOKUP) */}
          {/* ================================================================= */}
          {activeTab === 'search' && (
            <div className="space-y-6 animate-in fade-in duration-150">
              <div>
                <h2 className="text-lg font-bold text-slate-900 font-heading">
                  Unified Participant Search
                </h2>
                <p className="text-xs text-slate-500">
                  Search across Registration and Abstract records simultaneously to inspect linked delegate dossiers.
                </p>
              </div>

              {/* Search Input Bar */}
              <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs space-y-2">
                <div className="relative">
                  <Search className="w-5 h-5 absolute left-3.5 top-3 text-purple-600" />
                  <input
                    type="text"
                    value={unifiedSearchQuery}
                    onChange={(e) => setUnifiedSearchQuery(e.target.value)}
                    placeholder="Enter Delegate Name, Email, Registration ID (e.g. AICONDD001) or Abstract ID..."
                    className="w-full text-sm pl-11 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-purple-500 focus:ring-1 focus:ring-purple-400"
                  />
                </div>
                <div className="flex items-center gap-2 text-[11px] text-slate-400">
                  <span>Try searching:</span>
                  <button
                    onClick={() => setUnifiedSearchQuery('AICONDD')}
                    className="text-purple-600 hover:underline cursor-pointer"
                  >
                    AICONDD
                  </button>
                  <span>·</span>
                  <button
                    onClick={() => setUnifiedSearchQuery('srmist.edu.in')}
                    className="text-purple-600 hover:underline cursor-pointer"
                  >
                    @srmist.edu.in
                  </button>
                </div>
              </div>

              {/* Results */}
              <div className="space-y-4">
                {unifiedSearchQuery && unifiedSearchResults.length === 0 ? (
                  <div className="bg-white p-8 rounded-xl border border-slate-200 text-center text-slate-400 text-xs">
                    No participants found matching "{unifiedSearchQuery}".
                  </div>
                ) : (
                  unifiedSearchResults.map((reg) => {
                    const linkedAbs = abstracts.find(
                      (a) => a.registrationId === reg.registrationId || a.id === reg.linkedAbstractId
                    );

                    return (
                      <div
                        key={reg.id}
                        className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden p-5 space-y-4"
                      >
                        {/* Top bar */}
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-slate-100 gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold text-sm text-purple-700 bg-purple-50 px-2.5 py-1 rounded-md border border-purple-200">
                              {reg.registrationId || reg.id}
                            </span>
                            <span className="text-xs text-slate-400 font-mono">
                              Doc Ref: {reg.id}
                            </span>
                          </div>
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase self-start sm:self-auto ${
                              reg.paymentStatus === 'Verified'
                                ? 'bg-emerald-100 text-emerald-800'
                                : reg.paymentStatus === 'Rejected'
                                ? 'bg-red-100 text-red-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            Payment: {reg.paymentStatus}
                          </span>
                        </div>

                        {/* Two Columns: Registration & Abstract */}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          {/* Left: Registration Details */}
                          <div className="space-y-2 bg-slate-50/70 p-3.5 rounded-lg border border-slate-100 text-xs">
                            <div className="font-bold text-slate-900 text-sm">
                              {formatParticipantDisplayName(reg)}
                            </div>
                            <div className="text-slate-600">{reg.email} · {reg.mobile}</div>
                            <div className="text-slate-600">{reg.institution}</div>
                            {formatAcademicProfileSummary(reg) && (
                              <div className="text-slate-500">
                                <strong>Profile:</strong> {formatAcademicProfileSummary(reg)}
                              </div>
                            )}
                            <div className="text-slate-500 pt-1">
                              <strong>Category:</strong> {reg.category} | <strong>Mode:</strong> {reg.participationMode}
                            </div>
                            <div className="text-slate-500 flex flex-wrap items-center justify-between gap-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span>
                                  <strong>Fee:</strong> ₹{reg.paymentAmount || reg.amount || 2000} | <strong>UTR:</strong> <span className="font-mono">{reg.transactionReference}</span>
                                </span>
                                {duplicateUtrAnalysis.conflictingRecordIds.has(reg.id) && (
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-100 text-red-800 border border-red-300 text-[10px] font-bold">
                                    <AlertTriangle className="w-3 h-3" />
                                    Duplicate UTR
                                  </span>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => setPreviewProofReg(reg)}
                                className="px-2 py-0.5 bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 rounded text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Eye className="w-3 h-3" />
                                <span>View Proof</span>
                              </button>
                            </div>
                            <div className="text-slate-500">
                              <strong>Food Preference:</strong> {formatFoodPreferenceDisplay(reg)}
                            </div>
                            <div className="pt-2 flex flex-wrap gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  openPdfPreview({
                                    title: 'Registration Receipt PDF',
                                    subtitle: `${reg.registrationId || reg.id} · ${formatParticipantDisplayName(reg)}`,
                                    build: () => createRegistrationSubmissionReceiptPreviewUrl(reg),
                                    onDownload: () => generateRegistrationSubmissionReceiptPDF(reg),
                                  })
                                }
                                className="px-2.5 py-1 bg-slate-700 hover:bg-slate-800 text-white font-semibold rounded-md text-[11px] cursor-pointer inline-flex items-center gap-1"
                              >
                                <Eye className="w-3 h-3" />
                                <span>Preview Receipt</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => generateRegistrationSubmissionReceiptPDF(reg)}
                                className="px-2.5 py-1 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 font-semibold rounded-md text-[11px] cursor-pointer inline-flex items-center gap-1"
                              >
                                <Download className="w-3 h-3" />
                                <span>Receipt PDF</span>
                              </button>

                              {reg.paymentStatus === 'Verified' && reg.registrationStatus === 'Approved' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openPdfPreview({
                                        title: 'Registration Confirmation PDF',
                                        subtitle: `${reg.registrationId || reg.id} · ${formatParticipantDisplayName(reg)}`,
                                        build: () => createRegistrationConfirmationPreviewUrl(reg),
                                        onDownload: () => generateRegistrationReceiptPDF(reg),
                                      })
                                    }
                                    className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-md text-[11px] cursor-pointer inline-flex items-center gap-1"
                                  >
                                    <Eye className="w-3 h-3" />
                                    <span>Preview Confirmation PDF</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => generateRegistrationReceiptPDF(reg)}
                                    className="px-2.5 py-1 bg-white hover:bg-slate-100 text-indigo-700 border border-indigo-200 font-semibold rounded-md text-[11px] cursor-pointer inline-flex items-center gap-1"
                                  >
                                    <Download className="w-3 h-3" />
                                    <span>Download PDF</span>
                                  </button>
                                </>
                              )}
                            </div>
                          </div>

                          {/* Right: Linked Abstract */}
                          <div className="space-y-2 bg-purple-50/40 p-3.5 rounded-lg border border-purple-100 text-xs">
                            <div className="flex items-center justify-between">
                              <span className="text-[11px] font-bold uppercase tracking-wider text-purple-900">
                                Linked Scientific Abstract
                              </span>
                              {linkedAbs && (
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                    linkedAbs.status === 'Accepted'
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : 'bg-blue-100 text-blue-800'
                                  }`}
                                >
                                  {linkedAbs.status}
                                </span>
                              )}
                            </div>

                            {linkedAbs ? (
                              <div className="space-y-1.5">
                                <div className="font-mono font-bold text-purple-700">
                                  {linkedAbs.id}
                                </div>
                                <div className="font-semibold text-slate-900 line-clamp-2">
                                  {linkedAbs.title}
                                </div>
                                <div className="text-slate-600">
                                  <strong>Track:</strong> {linkedAbs.trackId}
                                </div>
                                <div className="text-slate-600 flex items-center gap-2">
                                  <span><strong>Preferred:</strong> {linkedAbs.presentationPreference || 'None'}</span>
                                  <span>·</span>
                                  <span>
                                    <strong>Allotted:</strong>{' '}
                                    <span className={linkedAbs.allottedPresentationFormat ? 'text-purple-700 font-bold' : 'text-amber-700'}>
                                      {linkedAbs.allottedPresentationFormat || 'Pending Allocation'}
                                    </span>
                                  </span>
                                </div>
                                <div className="pt-2 flex flex-wrap gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openPdfPreview({
                                        title: 'Abstract Submission Acknowledgement PDF',
                                        subtitle: `${linkedAbs.id} · ${reg.fullName}`,
                                        build: () => createAbstractSubmissionAckPreviewUrl(linkedAbs, reg),
                                        onDownload: () => generateSubmissionReceiptPDF(linkedAbs, reg),
                                      })
                                    }
                                    className="px-2.5 py-1 bg-purple-600 hover:bg-purple-700 text-white font-semibold rounded-md text-[11px] cursor-pointer inline-flex items-center gap-1"
                                  >
                                    <Eye className="w-3 h-3" />
                                    <span>Preview Ack PDF</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => generateSubmissionReceiptPDF(linkedAbs, reg)}
                                    className="px-2.5 py-1 bg-white hover:bg-purple-50 text-purple-700 border border-purple-200 font-semibold rounded-md text-[11px] cursor-pointer inline-flex items-center gap-1"
                                  >
                                    <Download className="w-3 h-3" />
                                    <span>Ack PDF</span>
                                  </button>
                                  {linkedAbs.status === 'Accepted' && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          openPdfPreview({
                                            title: 'Consolidated Abstract Acceptance & Presentation Allocation PDF',
                                            subtitle: `${linkedAbs.id}${linkedAbs.presentationAllocationId ? ` · ${linkedAbs.presentationAllocationId}` : ''} · ${reg.fullName}`,
                                            build: () => createAbstractAcceptanceLetterPreviewUrl(linkedAbs, reg),
                                            onDownload: () => generateAcceptanceLetterPDF(linkedAbs, reg),
                                          })
                                        }
                                        className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-md text-[11px] cursor-pointer inline-flex items-center gap-1"
                                      >
                                        <Award className="w-3 h-3" />
                                        <span>Preview Acceptance PDF</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => generateAcceptanceLetterPDF(linkedAbs, reg)}
                                        className="px-2.5 py-1 bg-white hover:bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold rounded-md text-[11px] cursor-pointer inline-flex items-center gap-1"
                                      >
                                        <Download className="w-3 h-3" />
                                        <span>Acceptance PDF</span>
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            ) : (
                              <div className="text-slate-400 py-3 text-center">
                                No abstract submitted yet for this Registration ID.
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* ================================================================= */}
          {/* MODULE 5: REPORTS & EXCEL EXPORT */}
          {/* ================================================================= */}
          {activeTab === 'reports' && (
            <div className="space-y-6 animate-in fade-in duration-150">
              <div>
                <h2 className="text-lg font-bold text-slate-900 font-heading">
                  Reports & Excel Export
                </h2>
                <p className="text-xs text-slate-500">
                  Export conference dossiers directly into formatted Excel (.xlsx) workbooks for scientific and administrative review.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {/* Export 1: All Registrations */}
                <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-2xs space-y-4 flex flex-col justify-between">
                  <div className="space-y-2">
                    <div className="w-10 h-10 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center">
                      <FileSpreadsheet className="w-5 h-5" />
                    </div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Registration Dossier (.xlsx)
                    </h3>
                    <p className="text-xs text-slate-500 leading-relaxed">
                      Complete participant directory including Registration IDs, categories, phone, email, fee, UTR codes, dietary preferences, and verification status.
                    </p>
                  </div>
                  <button
                    onClick={() => exportRegistrationsToExcel(visibleRegistrations)}
                    className="w-full py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg flex items-center justify-center gap-2 cursor-pointer shadow-xs"
                  >
                    <Download className="w-4 h-4" />
                    <span>Download Registrations ({visibleRegistrations.length})</span>
                  </button>
                </div>

                {/* Export 2: All Abstracts */}
                <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-2xs space-y-4 flex flex-col justify-between">
                  <div className="space-y-2">
                    <div className="w-10 h-10 rounded-lg bg-purple-50 text-purple-600 flex items-center justify-center">
                      <FileText className="w-5 h-5" />
                    </div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Abstract Submissions (.xlsx)
                    </h3>
                    <p className="text-xs text-slate-500 leading-relaxed">
                      All scientific papers with AICONDD-ABS-xxx IDs, linked Registration IDs, titles, author metadata, co-authors, keywords, tracks, and review evaluations.
                    </p>
                  </div>
                  <button
                    onClick={() => exportAbstractsToExcel(visibleAbstracts, 'AICONDD_Abstract_Submissions_2027.xlsx', registrations)}
                    className="w-full py-2 bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold rounded-lg flex items-center justify-center gap-2 cursor-pointer shadow-xs"
                  >
                    <Download className="w-4 h-4" />
                    <span>Download Abstracts ({visibleAbstracts.length})</span>
                  </button>
                </div>

                {/* Export 3: Master Linked Participant Report */}
                <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-2xs space-y-4 flex flex-col justify-between">
                  <div className="space-y-2">
                    <div className="w-10 h-10 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center">
                      <LinkIcon className="w-5 h-5" />
                    </div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Master Participant List (.xlsx)
                    </h3>
                    <p className="text-xs text-slate-500 leading-relaxed">
                      Unified workbook mapping each Registration ID to its payment verification status, corresponding Abstract ID, and review outcome.
                    </p>
                  </div>
                  <button
                    onClick={() => exportMasterParticipantsToExcel(visibleRegistrations, visibleAbstracts)}
                    className="w-full py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-lg flex items-center justify-center gap-2 cursor-pointer shadow-xs"
                  >
                    <Download className="w-4 h-4" />
                    <span>Download Master Workbook</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* ================================================================= */}
          {/* MODULE 6: DATABASE BACKUP & RECOVERY */}
          {/* ================================================================= */}
          {activeTab === 'backup' && (
            <AdminBackupManager
              user={user}
              onStatusMessage={(msg) => setActionSuccessMsg(msg)}
            />
          )}

          {/* ================================================================= */}
          {/* MODULE 8: ACCOUNT SETTINGS */}
          {/* ================================================================= */}
          {activeTab === 'settings' && (
            <div className="max-w-2xl space-y-6 animate-in fade-in duration-150">
              <div>
                <h2 className="text-lg font-bold text-slate-900 font-heading">
                  Account Settings & Security
                </h2>
                <p className="text-xs text-slate-500">
                  Organising Secretary credentials, password updates, and system environment info.
                </p>
              </div>

              {/* Profile Card */}
              <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-2xs space-y-3 text-xs">
                <div className="font-bold text-slate-900 text-sm">Organising Secretary Profile</div>
                <div className="grid grid-cols-2 gap-3 text-slate-600">
                  <div>
                    <span className="text-[10px] uppercase text-slate-400 block font-semibold">Name</span>
                    <strong className="text-slate-800">Dr. N. Damodharan</strong>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase text-slate-400 block font-semibold">Designation</span>
                    <strong className="text-slate-800">Organising Secretary · Vice Principal</strong>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase text-slate-400 block font-semibold">Institution</span>
                    <strong className="text-slate-800">SRM College of Pharmacy, SRMIST</strong>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase text-slate-400 block font-semibold">Username / Email</span>
                    <strong className="text-slate-800 font-mono">
                      {user?.email || ORG_SECRETARY_EMAIL}
                    </strong>
                  </div>
                </div>
              </div>

              {/* Password Change Form */}
              <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-2xs space-y-4">
                <div className="space-y-1">
                  <h3 className="text-sm font-bold text-slate-900">
                    Change Password
                  </h3>
                  <p className="text-xs text-slate-500">
                    Verify your current password to securely update the password for your existing Org. Secretary account.
                  </p>
                </div>

                {passwordChangeMsg && (
                  <div
                    className={`p-3 rounded-lg text-xs flex items-start gap-2 ${
                      passwordChangeMsg.type === 'success'
                        ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                        : 'bg-red-50 text-red-800 border border-red-200'
                    }`}
                  >
                    {passwordChangeMsg.type === 'success' ? (
                      <Check className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    )}
                    <span>{passwordChangeMsg.text}</span>
                  </div>
                )}

                <form onSubmit={handleChangePassword} className="space-y-3 text-xs">
                  <div className="space-y-1">
                    <label
                      htmlFor="settings-current-password"
                      className="font-semibold text-slate-700"
                    >
                      Current Password
                    </label>
                    <input
                      id="settings-current-password"
                      type="password"
                      required
                      autoComplete="current-password"
                      value={currentPasswordInput}
                      onChange={(e) => setCurrentPasswordInput(e.target.value)}
                      placeholder="Enter your current password"
                      className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="settings-new-password"
                      className="font-semibold text-slate-700"
                    >
                      New Password
                    </label>
                    <input
                      id="settings-new-password"
                      type="password"
                      required
                      minLength={MIN_ADMIN_PASSWORD_LENGTH}
                      autoComplete="new-password"
                      value={newPasswordInput}
                      onChange={(e) => setNewPasswordInput(e.target.value)}
                      placeholder={`Minimum ${MIN_ADMIN_PASSWORD_LENGTH} characters`}
                      className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="settings-confirm-password"
                      className="font-semibold text-slate-700"
                    >
                      Confirm New Password
                    </label>
                    <input
                      id="settings-confirm-password"
                      type="password"
                      required
                      minLength={MIN_ADMIN_PASSWORD_LENGTH}
                      autoComplete="new-password"
                      value={confirmPasswordInput}
                      onChange={(e) => setConfirmPasswordInput(e.target.value)}
                      placeholder="Re-enter new password"
                      className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-purple-500 focus:ring-1 focus:ring-purple-500/30"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isChangingPassword}
                    className="px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white font-semibold rounded-lg text-xs cursor-pointer shadow-xs disabled:opacity-50 transition-colors"
                  >
                    {isChangingPassword ? 'Updating Password...' : 'Update Password'}
                  </button>
                </form>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* ===================================================================== */}
      {/* MODAL 1: REGISTRATION SCRUTINY & VERIFICATION */}
      {/* ===================================================================== */}
      {selectedReg && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white max-w-2xl w-full rounded-2xl shadow-2xl overflow-hidden border border-slate-200 animate-in fade-in zoom-in-95 duration-150">
            <div className="p-5 bg-[#0B112C] text-white flex items-center justify-between">
              <div>
                <span className="text-[10px] uppercase font-bold text-cyan-300 font-mono tracking-wider">
                  Registration Scrutiny
                </span>
                <h3 className="text-base font-bold font-heading">
                  {formatParticipantDisplayName(selectedReg)}
                </h3>
              </div>
              <button
                onClick={() => setSelectedReg(null)}
                className="p-1 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-5 text-xs max-h-[75vh] overflow-y-auto">
              {/* ID Status Banner */}
              <div className="p-3 bg-purple-50 border border-purple-200 rounded-xl flex items-center justify-between">
                <div>
                  <span className="text-[10px] uppercase text-purple-700 font-bold block">
                    Official Registration ID
                  </span>
                  <span className="font-mono font-bold text-sm text-purple-900">
                    {selectedReg.registrationId || 'Pending ID (Legacy record)'}
                  </span>
                </div>
                <span className="font-mono text-[11px] text-slate-500">
                  Ref: {selectedReg.id}
                </span>
              </div>

              {/* Details Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 p-4 bg-slate-50 rounded-xl border border-slate-200">
                <div>
                  <span className="text-[10px] uppercase text-slate-400 font-semibold block">Email</span>
                  <strong className="text-slate-800">{selectedReg.email}</strong>
                </div>
                <div>
                  <span className="text-[10px] uppercase text-slate-400 font-semibold block">Mobile</span>
                  <strong className="text-slate-800">{selectedReg.mobile}</strong>
                </div>
                <div>
                  <span className="text-[10px] uppercase text-slate-400 font-semibold block">Institution</span>
                  <strong className="text-slate-800">{selectedReg.institution}</strong>
                </div>
                <div>
                  <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                    Institution Category
                  </span>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                    <strong className="text-slate-800">
                      {formatInstitutionCategoryLabel(selectedReg.institutionCategory)}
                    </strong>
                    <select
                      aria-label="Update institution category"
                      value={normalizeInstitutionCategory(selectedReg.institutionCategory) || ''}
                      disabled={updatingInstCatId === selectedReg.id}
                      onChange={(e) => {
                        const val = e.target.value as InstitutionCategoryValue | '';
                        if (val === 'internal' || val === 'external') {
                          handleUpdateRegistrationInstitutionCategory(selectedReg, val);
                        }
                      }}
                      className="text-[10px] px-1.5 py-0.5 rounded border border-slate-300 bg-white text-slate-700 font-semibold outline-none cursor-pointer"
                    >
                      {!normalizeInstitutionCategory(selectedReg.institutionCategory) && (
                        <option value="">Assign...</option>
                      )}
                      <option value="internal">Internal</option>
                      <option value="external">External</option>
                    </select>
                  </div>
                </div>
                <div>
                  <span className="text-[10px] uppercase text-slate-400 font-semibold block">Category</span>
                  <strong className="text-slate-800">{selectedReg.category}</strong>
                </div>
                {(() => {
                  const detailRows = getParticipantStructuredDetailRows(selectedReg);
                  if (detailRows.length === 0) {
                    return (
                      <div>
                        <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                          Designation
                        </span>
                        <strong className="text-slate-800">N/A</strong>
                      </div>
                    );
                  }
                  return detailRows.map((row) => (
                    <div key={row.label}>
                      <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                        {row.label}
                      </span>
                      <strong className="text-slate-800">{row.value}</strong>
                    </div>
                  ));
                })()}
                <div>
                  <span className="text-[10px] uppercase text-slate-400 font-semibold block">Food Preference</span>
                  <strong className="text-slate-800">{formatFoodPreferenceDisplay(selectedReg)}</strong>
                </div>
              </div>

              {/* Payment Section */}
              <div className="p-4 bg-amber-50/60 rounded-xl border border-amber-200 space-y-2">
                <span className="text-[10px] uppercase font-bold text-amber-900 block">
                  Payment Transaction Data
                </span>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <div>
                    <span className="text-[10px] uppercase text-slate-500 block">Fee Amount</span>
                    <strong className="font-mono text-sm text-slate-900">₹{selectedReg.paymentAmount || selectedReg.amount || 2000}</strong>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase text-slate-500 block">Transaction Reference (UTR)</span>
                    <strong className="font-mono text-sm text-purple-900">{selectedReg.transactionReference}</strong>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase text-slate-500 block">Proof Receipt</span>
                    <div className="flex items-center gap-2 mt-0.5">
                      <span className="truncate block font-mono text-slate-700 text-xs max-w-[120px]">
                        {selectedReg.paymentProofName || 'Attached receipt'}
                      </span>
                      <button
                        type="button"
                        onClick={() => setPreviewProofReg(selectedReg)}
                        className="px-2 py-0.5 bg-purple-600 hover:bg-purple-700 text-white rounded text-[10px] font-bold uppercase tracking-wider inline-flex items-center gap-1 cursor-pointer shadow-2xs"
                      >
                        <Eye className="w-3 h-3" />
                        <span>View Proof</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Duplicate UTR Scrutiny Alert & Exception Audit Info */}
                {(() => {
                  const modalConflicts = getConflictingRegistrationsForRecord(
                    selectedReg,
                    registrations,
                    duplicateUtrAnalysis
                  );
                  if (modalConflicts.length === 0 && !selectedReg.duplicateUtrExceptionApproved) {
                    return null;
                  }
                  return (
                    <div className="pt-2 space-y-2">
                      {modalConflicts.length > 0 && (
                        <div className="p-3 bg-red-50 border border-red-300 rounded-lg space-y-1.5">
                          <div className="flex items-center gap-1.5 text-red-800 font-bold text-[11px] uppercase">
                            <AlertTriangle className="w-4 h-4 shrink-0" />
                            <span>
                              Duplicate UTR Conflict Detected ({modalConflicts.length} other registration{modalConflicts.length === 1 ? '' : 's'})
                            </span>
                          </div>
                          <p className="text-[11px] text-red-800 leading-snug">
                            This payment transaction ID matches other registration record(s) in Firestore. Direct verification is blocked; clicking <strong>Verify</strong> will require the Authorised Exception process with a logged audit reason.
                          </p>
                          <div className="space-y-1 pt-0.5">
                            {modalConflicts.map((c) => (
                              <div
                                key={c.id}
                                className="text-[11px] bg-white/90 border border-red-200 rounded px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2"
                              >
                                <div>
                                  <span className="font-mono font-bold text-red-900">
                                    {c.registrationId || c.id}
                                  </span>{' '}
                                  · <span className="font-semibold text-slate-800">{c.fullName}</span>{' '}
                                  <span className="text-slate-500">({c.email})</span>
                                </div>
                                <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                                  {c.paymentStatus}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                      {selectedReg.duplicateUtrExceptionApproved && (
                        <div className="p-2.5 bg-amber-100/80 border border-amber-300 rounded-lg text-[11px] text-amber-950 space-y-0.5">
                          <div className="font-bold uppercase text-[10px] text-amber-900">
                            Authorised Duplicate UTR Exception Logged
                          </div>
                          <div>
                            <strong>Reason:</strong> {selectedReg.duplicateUtrExceptionReason || 'Recorded'}
                          </div>
                          <div className="text-[10px] text-amber-800">
                            Authorised by {selectedReg.duplicateUtrExceptionApprovedBy || selectedReg.verifiedBy || 'Org. Secretary'}
                            {selectedReg.duplicateUtrExceptionApprovedAt
                              ? ` on ${new Date(selectedReg.duplicateUtrExceptionApprovedAt).toLocaleString('en-IN')}`
                              : ''}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>

              {/* Atomic Participant Identity / Contact Details Editor */}
              <EditRegistrationIdentifiersPanel
                registration={selectedReg}
                adminEmail={user?.email || 'org.secy.cp@srmist.edu.in'}
                onUpdated={(updated) => {
                  setSelectedReg(updated);
                  setActionSuccessMsg(
                    `Updated participant identity/contact details for ${updated.registrationId || updated.id} with atomic uniqueness checks.`
                  );
                }}
              />

              {/* Email Notification Status Panel */}
              <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-2.5">
                <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase text-slate-700">
                  <Mail className="w-3.5 h-3.5 text-purple-600" />
                  <span>Email Notification Status</span>
                </div>
                {(() => {
                  const regView = resolveRegistrationEmailView(selectedReg, emailLogMap);
                  const {
                    doneEventId: doneId,
                    confEventId: confId,
                    doneStatus,
                    confStatus,
                    doneSentAt,
                    confSentAt,
                    doneError,
                    confError,
                    isVerified,
                    canRetryDone,
                    canRetryConf,
                  } = regView;

                  return (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="bg-white p-3 rounded-lg border border-slate-200 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-800">Registration Done Email</span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                              doneStatus === 'Sent'
                                ? 'bg-emerald-100 text-emerald-800'
                                : doneStatus === 'Already Sent'
                                ? 'bg-sky-100 text-sky-800'
                                : doneStatus === 'Duplicate Suppressed'
                                ? 'bg-orange-100 text-orange-800'
                                : doneStatus === 'Failed'
                                ? 'bg-red-100 text-red-800'
                                : doneStatus === 'Pending'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            {doneStatus}
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {doneStatus === 'Sent' && doneSentAt
                            ? `Sent: ${new Date(doneSentAt).toLocaleString('en-IN')}`
                            : doneStatus === 'Already Sent'
                            ? doneSentAt
                              ? `Already Sent · Original dispatch: ${new Date(doneSentAt).toLocaleString('en-IN')} (no new email sent)`
                              : 'Already Sent previously (no new email sent)'
                            : doneStatus === 'Duplicate Suppressed'
                            ? `Duplicate Suppressed (no new email sent)${doneError ? ` · ${doneError}` : ''}`
                            : doneError
                            ? `Error: ${doneError}`
                            : doneStatus === 'Pending'
                            ? 'Dispatch in progress...'
                            : 'Not sent for this registration instance'}
                        </div>
                        {canRetryDone && (
                          <button
                            type="button"
                            disabled={retryingEmailEventId === doneId}
                            onClick={() =>
                              handleRetryOrSendEmail({
                                eventId: doneId,
                                eventType: 'registration_received',
                                registration: selectedReg,
                              })
                            }
                            className="px-2.5 py-1 rounded bg-purple-600 hover:bg-purple-700 text-white text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <RefreshCw className={`w-3 h-3 ${retryingEmailEventId === doneId ? 'animate-spin' : ''}`} />
                            <span>
                              {doneStatus === 'Failed' ? 'Retry Email' : 'Send Email'}
                            </span>
                          </button>
                        )}
                      </div>

                      <div className="bg-white p-3 rounded-lg border border-slate-200 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-800">Registration Confirmation (+ PDF)</span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                              confStatus === 'Sent'
                                ? 'bg-emerald-100 text-emerald-800'
                                : confStatus === 'Already Sent'
                                ? 'bg-sky-100 text-sky-800'
                                : confStatus === 'Duplicate Suppressed'
                                ? 'bg-orange-100 text-orange-800'
                                : confStatus === 'Failed'
                                ? 'bg-red-100 text-red-800'
                                : confStatus === 'Pending'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            {confStatus}
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {confStatus === 'Sent' && confSentAt
                            ? `Sent: ${new Date(confSentAt).toLocaleString('en-IN')}`
                            : confStatus === 'Already Sent'
                            ? confSentAt
                              ? `Already Sent · Original dispatch: ${new Date(confSentAt).toLocaleString('en-IN')} (no new email sent)`
                              : 'Already Sent previously (no new email sent)'
                            : confStatus === 'Duplicate Suppressed'
                            ? `Duplicate Suppressed (no new email sent)${confError ? ` · ${confError}` : ''}`
                            : confError
                            ? `Error: ${confError}`
                            : isVerified
                            ? 'Eligible for confirmation dispatch'
                            : 'Sent automatically after payment verification'}
                        </div>
                        {canRetryConf && (
                          <button
                            type="button"
                            disabled={retryingEmailEventId === confId}
                            onClick={() =>
                              handleRetryOrSendEmail({
                                eventId: confId,
                                eventType: 'registration_confirmation',
                                registration: selectedReg,
                              })
                            }
                            className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <RefreshCw className={`w-3 h-3 ${retryingEmailEventId === confId ? 'animate-spin' : ''}`} />
                            <span>
                              {confStatus === 'Failed'
                                ? 'Retry Email'
                                : 'Send Confirmation Email'}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Remarks textarea */}
              <div className="space-y-1">
                <label className="font-bold text-slate-700 text-[11px] uppercase">
                  Org. Secretary Audit Remarks
                </label>
                <textarea
                  rows={2}
                  value={actionRemarks}
                  onChange={(e) => setActionRemarks(e.target.value)}
                  placeholder="Enter remarks (e.g. UTR verified against bank portal)..."
                  className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-lg text-xs outline-none focus:border-purple-500"
                />
              </div>

              {/* Official Institutional Document Actions */}
              <div className="space-y-2.5">
                {/* 1. Initial Registration Receipt PDF (Always available for admin record-keeping) */}
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl flex flex-wrap items-center justify-between gap-2.5">
                  <div>
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-800 block">
                      Registration Receipt PDF (Initial Submission)
                    </span>
                    <span className="text-[11px] text-slate-600">
                      Available immediately for record-keeping while payment verification is pending or completed.
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        openPdfPreview({
                          title: 'Registration Receipt PDF',
                          subtitle: `${selectedReg.registrationId || selectedReg.id} · ${formatParticipantDisplayName(selectedReg)}`,
                          build: () => createRegistrationSubmissionReceiptPreviewUrl(selectedReg),
                          onDownload: () => generateRegistrationSubmissionReceiptPDF(selectedReg),
                        })
                      }
                      className="px-3 py-1.5 bg-slate-700 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>Preview Receipt</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => generateRegistrationSubmissionReceiptPDF(selectedReg)}
                      className="px-3 py-1.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download Receipt</span>
                    </button>
                  </div>
                </div>

                {/* 2. Official Registration Confirmation PDF (Verified & Approved Only) */}
                <div className="p-3.5 bg-indigo-50/70 border border-indigo-200 rounded-xl flex flex-wrap items-center justify-between gap-2.5">
                  <div>
                    <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-900 block">
                      Official Registration Confirmation PDF
                    </span>
                    <span className="text-[11px] text-slate-600">
                      {selectedReg.paymentStatus === 'Verified' && selectedReg.registrationStatus === 'Approved'
                        ? 'Registration is verified and approved. Preview or download the confirmation document.'
                        : 'Locked until payment is Verified and registration status is Approved.'}
                    </span>
                  </div>
                  {selectedReg.paymentStatus === 'Verified' && selectedReg.registrationStatus === 'Approved' ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          openPdfPreview({
                            title: 'Registration Confirmation PDF',
                            subtitle: `${selectedReg.registrationId || selectedReg.id} · ${formatParticipantDisplayName(selectedReg)}`,
                            build: () => createRegistrationConfirmationPreviewUrl(selectedReg),
                            onDownload: () => generateRegistrationReceiptPDF(selectedReg),
                          })
                        }
                        className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Preview PDF</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => generateRegistrationReceiptPDF(selectedReg)}
                        className="px-3 py-1.5 bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-300 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download PDF</span>
                      </button>
                    </div>
                  ) : (
                    <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 text-[10px] font-bold uppercase">
                      Verification Pending
                    </span>
                  )}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="pt-2 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div className="flex gap-2">
                  <button
                    disabled={processingAction}
                    onClick={() => handleVerifyPayment(selectedReg)}
                    className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs uppercase tracking-wider rounded-lg flex items-center gap-1.5 cursor-pointer shadow-xs disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{selectedReg.registrationId?.startsWith('AICONDD') ? 'Verify Payment' : 'Verify & Allocate AICONDD ID'}</span>
                  </button>

                  <button
                    disabled={processingAction}
                    onClick={() => handleRejectPayment(selectedReg)}
                    className="px-3 py-2 bg-red-600 hover:bg-red-700 text-white font-bold text-xs uppercase tracking-wider rounded-lg flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <XCircle className="w-4 h-4" />
                    <span>Reject</span>
                  </button>
                </div>

                <button
                  onClick={() => setSelectedReg(null)}
                  className="px-3 py-2 text-slate-500 hover:text-slate-800 text-xs font-semibold cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 2: UNIFIED ABSTRACT REVIEW, APPROVAL & PRESENTATION ALLOCATION  */}
      {/* ===================================================================== */}
      {liveSelectedAbs && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white max-w-2xl w-full rounded-2xl shadow-2xl overflow-hidden border border-slate-200 animate-in fade-in zoom-in-95 duration-150">
            <div className="p-5 bg-[#0B112C] text-white flex items-center justify-between gap-3">
              <div className="min-w-0">
                <span className="text-[10px] uppercase font-bold text-cyan-300 font-mono tracking-wider block">
                  Abstract Review &amp; Allocation · {liveSelectedAbs.id}
                </span>
                <h3 className="text-base font-bold font-heading line-clamp-2">
                  {liveSelectedAbs.title}
                </h3>
              </div>
              <button
                type="button"
                disabled={processingAction}
                onClick={closeAbstractReviewModal}
                aria-label="Close abstract review modal"
                className="p-1 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-white cursor-pointer disabled:opacity-40 shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-5 text-xs max-h-[78vh] overflow-y-auto">
              {/* Complete Abstract Metadata Grid */}
              {(() => {
                const linkedReg = getLinkedRegistrationForAbstract(liveSelectedAbs);
                const instCat = normalizeInstitutionCategory(linkedReg?.institutionCategory);
                const pStatus = linkedReg?.paymentStatus;
                const author = liveSelectedAbs.presentingAuthor || {};
                const institutionName =
                  author.affiliation || author.institution || linkedReg?.institution || '—';
                const canonicalTrack = CANONICAL_CONFERENCE_TRACKS.find(
                  (t) => t.id === resolveCanonicalTrackId(liveSelectedAbs.trackId)
                );
                const trackDisplay =
                  canonicalTrack?.fullTitle ||
                  SCIENTIFIC_TRACKS.find((t) => t.id === liveSelectedAbs.trackId)?.title ||
                  liveSelectedAbs.trackId;
                const coAuthorsList = Array.isArray(liveSelectedAbs.coAuthors)
                  ? liveSelectedAbs.coAuthors
                  : [];

                return (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 p-4 bg-slate-50 rounded-xl border border-slate-200">
                    <div>
                      <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                        Abstract ID
                      </span>
                      <strong className="text-purple-700 font-mono font-bold">
                        {liveSelectedAbs.id}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                        Registration ID
                      </span>
                      <strong className="text-purple-700 font-mono font-bold">
                        {liveSelectedAbs.registrationId}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                        Current Status
                      </span>
                      <span
                        className={`inline-block mt-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          liveSelectedAbs.status === 'Accepted'
                            ? 'bg-emerald-100 text-emerald-800'
                            : liveSelectedAbs.status === 'Rejected'
                            ? 'bg-red-100 text-red-800'
                            : liveSelectedAbs.status === 'Under Review'
                            ? 'bg-blue-100 text-blue-800'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {liveSelectedAbs.status === 'Accepted'
                          ? 'Approved (Accepted)'
                          : liveSelectedAbs.status}
                      </span>
                    </div>
                    <div className="col-span-2 sm:col-span-2">
                      <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                        Scientific Track
                      </span>
                      <strong className="text-slate-800">{trackDisplay}</strong>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                        Payment Status
                      </span>
                      {!pStatus ? (
                        <span className="text-slate-500 font-semibold">Unknown</span>
                      ) : (
                        <span
                          className={`inline-block mt-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            pStatus === 'Verified'
                              ? 'bg-emerald-100 text-emerald-800'
                              : pStatus === 'Rejected'
                              ? 'bg-red-100 text-red-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {pStatus}
                        </span>
                      )}
                    </div>
                    <div>
                      <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                        Presenting Author
                      </span>
                      <strong className="text-slate-800 block">
                        {author.fullName || author.name || '—'}
                      </strong>
                      {author.designation && (
                        <span className="text-[10px] text-slate-500 block">
                          {author.designation}
                        </span>
                      )}
                    </div>
                    <div>
                      <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                        Author Contact
                      </span>
                      <strong className="text-slate-800 break-all block">
                        {author.email || '—'}
                      </strong>
                      {(author.mobile || author.phone) && (
                        <span className="text-[10px] text-slate-500 block">
                          {author.mobile || author.phone}
                        </span>
                      )}
                    </div>
                    <div>
                      <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                        Author Preference (Ref)
                      </span>
                      <strong className="text-slate-800">
                        {liveSelectedAbs.presentationPreference ||
                          liveSelectedAbs.presentationType ||
                          'Not Specified'}
                      </strong>
                    </div>
                    <div className="col-span-2 sm:col-span-2">
                      <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                        Institution
                      </span>
                      <strong className="text-slate-800">{institutionName}</strong>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                        Institution Category
                      </span>
                      <strong
                        className={
                          instCat === 'internal'
                            ? 'text-purple-700'
                            : instCat === 'external'
                            ? 'text-cyan-700'
                            : 'text-amber-700'
                        }
                      >
                        {formatInstitutionCategoryLabel(linkedReg?.institutionCategory)}
                      </strong>
                    </div>
                    <div className="col-span-2 sm:col-span-3 pt-2 border-t border-slate-200/80">
                      <span className="text-[10px] uppercase text-slate-400 font-semibold block mb-1">
                        Co-Authors ({coAuthorsList.length})
                      </span>
                      {coAuthorsList.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {coAuthorsList.map((co, idx) => (
                            <span
                              key={`${co.name}-${idx}`}
                              className="px-2 py-0.5 rounded-md bg-white border border-slate-200 text-slate-700 text-[11px]"
                            >
                              <strong>{co.name}</strong>
                              {co.affiliation ? ` (${co.affiliation})` : ''}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-slate-500">None listed</span>
                      )}
                    </div>
                    {(liveSelectedAbs.reviewedBy || liveSelectedAbs.reviewedAt) && (
                      <div className="col-span-2 sm:col-span-3 pt-2 border-t border-slate-200/80 text-[11px] text-slate-600">
                        <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                          Existing Review Record
                        </span>
                        <span>
                          Reviewed by <strong>{liveSelectedAbs.reviewedBy || 'Org. Secretary'}</strong>
                          {liveSelectedAbs.reviewedAt
                            ? ` on ${new Date(liveSelectedAbs.reviewedAt).toLocaleString('en-IN')}`
                            : ''}
                          {liveSelectedAbs.reviewNotes
                            ? ` · Notes: "${liveSelectedAbs.reviewNotes}"`
                            : ''}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Abstract Content */}
              <div className="space-y-1.5">
                <span className="font-bold text-slate-700 text-[11px] uppercase block">
                  Abstract Content
                </span>
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg max-h-48 overflow-y-auto text-slate-700 leading-relaxed whitespace-pre-wrap">
                  {typeof liveSelectedAbs.abstractContent === 'string'
                    ? liveSelectedAbs.abstractContent
                    : liveSelectedAbs.abstractContent?.text || 'No text content available'}
                </div>
                {Array.isArray(liveSelectedAbs.keywords) && liveSelectedAbs.keywords.length > 0 && (
                  <div className="text-[11px] text-slate-600">
                    <strong>Keywords:</strong> {liveSelectedAbs.keywords.join(', ')}
                  </div>
                )}
              </div>

              {/* Feedback / Validation Banners */}
              {reviewModalSuccess && (
                <div
                  className={`p-3.5 rounded-xl border flex items-start gap-2.5 ${
                    reviewModalSuccess.emailStatus === 'Failed' ||
                    reviewModalSuccess.emailStatus === 'Duplicate Suppressed'
                      ? 'bg-amber-50 border-amber-300 text-amber-950'
                      : reviewModalSuccess.emailStatus === 'Already Sent'
                      ? 'bg-sky-50 border-sky-300 text-sky-950'
                      : 'bg-emerald-50 border-emerald-300 text-emerald-950'
                  }`}
                >
                  <CheckCircle2
                    className={`w-4 h-4 shrink-0 mt-0.5 ${
                      reviewModalSuccess.emailStatus === 'Failed' ||
                      reviewModalSuccess.emailStatus === 'Duplicate Suppressed'
                        ? 'text-amber-600'
                        : reviewModalSuccess.emailStatus === 'Already Sent'
                        ? 'text-sky-600'
                        : 'text-emerald-600'
                    }`}
                  />
                  <div className="space-y-1">
                    <div className="font-bold">
                      Abstract Approved &amp; Presentation Allocated Successfully
                    </div>
                    <div>
                      Presentation ID:{' '}
                      <strong className="font-mono text-indigo-900">
                        {reviewModalSuccess.allocationId}
                      </strong>{' '}
                      · Category: <strong>{reviewModalSuccess.category}</strong>
                    </div>
                    <div className="text-[11px] flex flex-wrap items-center gap-1.5 pt-0.5">
                      <span
                        className={`px-1.5 py-0.5 rounded font-semibold ${
                          reviewModalSuccess.pdfStatus === 'Generated'
                            ? 'bg-indigo-100 text-indigo-800'
                            : reviewModalSuccess.pdfStatus === 'Failed'
                            ? 'bg-red-100 text-red-800'
                            : 'bg-white/80 text-slate-700'
                        }`}
                      >
                        {reviewModalSuccess.pdfStatus === 'Generated'
                          ? 'PDF Generated'
                          : reviewModalSuccess.pdfStatus === 'Failed'
                          ? 'PDF Failed'
                          : reviewModalSuccess.pdfStatus === 'Pending'
                          ? 'PDF Pending'
                          : 'Generating PDF...'}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded font-semibold ${
                          reviewModalSuccess.emailStatus === 'Sent'
                            ? 'bg-emerald-100 text-emerald-800'
                            : reviewModalSuccess.emailStatus === 'Already Sent'
                            ? 'bg-sky-100 text-sky-800'
                            : reviewModalSuccess.emailStatus === 'Duplicate Suppressed'
                            ? 'bg-orange-100 text-orange-800'
                            : reviewModalSuccess.emailStatus === 'Failed'
                            ? 'bg-red-100 text-red-800'
                            : 'bg-white/80 text-slate-700'
                        }`}
                      >
                        {reviewModalSuccess.emailStatus === 'Sent'
                          ? 'Email Sent'
                          : reviewModalSuccess.emailStatus === 'Already Sent'
                          ? 'Already Sent · No New Email Sent'
                          : reviewModalSuccess.emailStatus === 'Duplicate Suppressed'
                          ? 'Duplicate Suppressed · No New Email Sent'
                          : reviewModalSuccess.emailStatus === 'Failed'
                          ? 'Email Failed · Retry Available'
                          : 'Sending Consolidated Email...'}
                      </span>
                      {reviewModalSuccess.emailError && (
                        <span className="text-red-800">
                          ({reviewModalSuccess.emailError})
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {reviewModalError && (
                <div className="p-3.5 rounded-xl bg-red-50 border border-red-300 text-red-900 flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <span>{reviewModalError}</span>
                </div>
              )}

              {/* Unified Presentation Category Selection & Approval / Approved Allocation Panel */}
              {liveSelectedAbs.status === 'Accepted' ? (
                <div className="p-4 bg-indigo-50/70 rounded-xl border border-indigo-200 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Award className="w-4 h-4 text-indigo-700" />
                      <span className="text-xs font-bold text-indigo-950 uppercase tracking-wide">
                        Approved &amp; Presentation Allocated
                      </span>
                    </div>
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-emerald-100 text-emerald-800 border border-emerald-200">
                      Approved · Active Allocation
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 p-3 bg-white rounded-lg border border-indigo-100">
                    <div>
                      <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                        Original Abstract ID
                      </span>
                      <strong className="font-mono text-purple-800">{liveSelectedAbs.id}</strong>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                        Presentation ID
                      </span>
                      <strong className="font-mono text-indigo-950 text-sm">
                        {liveSelectedAbs.presentationAllocationId || 'Not Allocated'}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                        Presentation Category
                      </span>
                      <strong className="text-purple-900">
                        {getOfficialAllocationCategory(liveSelectedAbs) ||
                          liveSelectedAbs.allottedPresentationFormat ||
                          '—'}
                      </strong>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                    <span>
                      Approved/Allocated by{' '}
                      <strong>
                        {liveSelectedAbs.allocationCreatedBy ||
                          liveSelectedAbs.reviewedBy ||
                          'Org. Secretary'}
                      </strong>
                      {(liveSelectedAbs.allocationCreatedAt || liveSelectedAbs.reviewedAt) &&
                        ` on ${new Date(
                          liveSelectedAbs.allocationCreatedAt || liveSelectedAbs.reviewedAt || ''
                        ).toLocaleString('en-IN')}`}
                    </span>

                    <button
                      type="button"
                      disabled={processingAction}
                      onClick={() => openOfficialAllocationModal(liveSelectedAbs, true)}
                      className="px-3 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>
                        {isAbstractOfficiallyAllocated(liveSelectedAbs)
                          ? 'Change Category (Admin Correction)'
                          : 'Allocate Presentation ID'}
                      </span>
                    </button>
                  </div>

                  {Array.isArray(liveSelectedAbs.allocationHistory) &&
                    liveSelectedAbs.allocationHistory.length > 0 && (
                      <div className="pt-2 border-t border-indigo-200/70 space-y-1.5">
                        <span className="text-[10px] uppercase font-bold text-slate-600 block">
                          Allocation History ({liveSelectedAbs.allocationHistory.length})
                        </span>
                        <div className="space-y-1">
                          {[...liveSelectedAbs.allocationHistory].reverse().map((entry, idx) => (
                            <div
                              key={`${entry.allocationId}-${idx}`}
                              className="px-2.5 py-1.5 bg-white rounded border border-indigo-100 flex flex-wrap items-center justify-between gap-2 text-[10.5px]"
                            >
                              <div className="flex items-center gap-2">
                                <span className="font-mono font-bold text-indigo-900">
                                  {entry.allocationId}
                                </span>
                                <span className="text-slate-700 font-semibold">
                                  {entry.category}
                                </span>
                              </div>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold uppercase ${
                                  entry.status === 'Active'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : 'bg-slate-200 text-slate-700'
                                }`}
                              >
                                {entry.status}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                </div>
              ) : liveSelectedAbs.status === 'Rejected' ? (
                <div className="p-4 bg-red-50/80 rounded-xl border border-red-200 flex items-start gap-2.5 text-red-900">
                  <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="font-bold">Abstract Rejected</div>
                    <p className="text-[11px] leading-relaxed">
                      Rejected abstracts do not generate a Presentation ID and cannot be approved or
                      allocated. You may re-open it to Under Review only if an evaluation reset is
                      required.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="p-4 bg-purple-50/70 rounded-xl border border-purple-200 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Award className="w-4 h-4 text-purple-700" />
                      <span className="text-xs font-bold text-purple-900 uppercase tracking-wide">
                        Presentation Category (Mandatory for Approval)
                      </span>
                    </div>
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-800 border border-amber-200">
                      Not Allocated Until Approved
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {/* Author's Preferred Format (Read-Only Reference) */}
                    <div className="p-3 bg-white rounded-lg border border-slate-200">
                      <span className="text-[10px] uppercase text-slate-400 font-bold block mb-1">
                        Author&apos;s Preferred Format (Reference)
                      </span>
                      <div className="font-semibold text-slate-800 text-xs flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-slate-400"></span>
                        <span>
                          {liveSelectedAbs.presentationPreference ||
                            liveSelectedAbs.presentationType ||
                            'Not Specified'}
                        </span>
                      </div>
                    </div>

                    {/* Mandatory Presentation Category Selector */}
                    <div className="p-3 bg-white rounded-lg border border-purple-300">
                      <label
                        htmlFor="review-presentation-category"
                        className="text-[10px] uppercase text-purple-800 font-bold block mb-1"
                      >
                        Presentation Category <span className="text-red-600">*</span>
                      </label>
                      <select
                        id="review-presentation-category"
                        aria-label="Presentation Category"
                        disabled={processingAction}
                        value={reviewCategoryChoice}
                        onChange={(e) => {
                          setReviewCategoryChoice(e.target.value);
                          setApproveConfirmStep(false);
                          setReviewModalError(null);
                        }}
                        className="w-full p-1.5 bg-slate-50 border border-slate-300 rounded text-xs text-slate-900 font-semibold focus:outline-none focus:border-purple-600 disabled:opacity-50"
                      >
                        <option value="">-- Select Presentation Category --</option>
                        {OFFICIAL_ALLOCATION_CATEGORIES.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Selected Category Visible Preview (No ID generated until confirmed) */}
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-white border border-purple-200/80 text-[11px]">
                    {isValidOfficialAllocationCategory(reviewCategoryChoice) ? (
                      <>
                        <span className="text-purple-950 font-semibold">
                          Selected Category:{' '}
                          <strong className="text-purple-800">{reviewCategoryChoice}</strong>
                        </span>
                        <span className="font-mono text-[10.5px] font-bold text-indigo-800 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-200">
                          {reviewCategoryChoice === 'Oral Presentation'
                            ? 'ID Prefix: AICONDD-OR-2027-xxx'
                            : reviewCategoryChoice === 'Poster Presentation'
                            ? 'ID Prefix: AICONDD-POST-2027-xxx'
                            : 'ID Prefix: AICONDD-EPOST-2027-xxx'}
                        </span>
                      </>
                    ) : (
                      <span className="text-slate-500">
                        Select Oral Presentation, Poster Presentation, or E-Poster Presentation to
                        enable <strong>Approve &amp; Allocate</strong>. Presentation ID is generated
                        only upon final confirmation.
                      </span>
                    )}
                  </div>

                  {/* Confirmation Step Before Atomic Commit */}
                  {approveConfirmStep && isValidOfficialAllocationCategory(reviewCategoryChoice) && (
                    <div className="p-4 bg-white rounded-xl border-2 border-emerald-400 shadow-sm space-y-3">
                      <div className="flex items-start gap-2 text-emerald-950">
                        <Shield className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                        <div>
                          <div className="font-bold text-xs uppercase tracking-wide">
                            Confirm Abstract Approval &amp; Presentation Allocation
                          </div>
                          <p className="text-[11px] text-slate-600 mt-0.5">
                            Confirming will atomically mark this abstract as Approved, generate a
                            unique sequential Presentation ID, and save both approval and
                            allocation together.
                          </p>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 p-3 bg-slate-50 rounded-lg border border-slate-200 text-[11px]">
                        <div>
                          <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                            Abstract ID
                          </span>
                          <strong className="font-mono text-purple-800">
                            {liveSelectedAbs.id}
                          </strong>
                        </div>
                        <div>
                          <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                            Selected Presentation Category
                          </span>
                          <strong className="text-emerald-800">{reviewCategoryChoice}</strong>
                        </div>
                        <div className="sm:col-span-2">
                          <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                            Abstract Title
                          </span>
                          <strong className="text-slate-900">{liveSelectedAbs.title}</strong>
                        </div>
                        <div className="sm:col-span-2">
                          <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                            Presenting Author
                          </span>
                          <strong className="text-slate-900">
                            {liveSelectedAbs.presentingAuthor?.fullName ||
                              liveSelectedAbs.presentingAuthor?.name ||
                              '—'}
                          </strong>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={processingAction}
                          onClick={() => setApproveConfirmStep(false)}
                          className="px-3.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-lg text-xs cursor-pointer disabled:opacity-50"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={processingAction}
                          onClick={handleConfirmApproveAndAllocate}
                          className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs uppercase tracking-wider rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-xs"
                        >
                          {processingAction ? (
                            <>
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                              <span>Approving &amp; Allocating...</span>
                            </>
                          ) : (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Confirm Approve &amp; Allocate</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Email Notification Status Panel */}
              <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-2.5">
                <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase text-slate-700">
                  <Mail className="w-3.5 h-3.5 text-purple-600" />
                  <span>Abstract Email Notification Status</span>
                </div>
                {(() => {
                  const absView = resolveAbstractEmailView(liveSelectedAbs, emailLogMap);
                  const {
                    subEventId: subId,
                    accEventId: accId,
                    subStatus,
                    subSentAt,
                    subError,
                    canRetrySub,
                    accComm,
                  } = absView;
                  const linkedReg = getLinkedRegistrationForAbstract(liveSelectedAbs);
                  const isAccepted = liveSelectedAbs.status === 'Accepted';

                  return (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="bg-white p-3 rounded-lg border border-slate-200 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-800">Submission Ack (+ PDF)</span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                              subStatus === 'Sent'
                                ? 'bg-emerald-100 text-emerald-800'
                                : subStatus === 'Already Sent'
                                ? 'bg-sky-100 text-sky-800'
                                : subStatus === 'Duplicate Suppressed'
                                ? 'bg-orange-100 text-orange-800'
                                : subStatus === 'Failed'
                                ? 'bg-red-100 text-red-800'
                                : subStatus === 'Pending'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            {subStatus}
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {subStatus === 'Sent' && subSentAt
                            ? `Sent: ${new Date(subSentAt).toLocaleString('en-IN')}`
                            : subStatus === 'Already Sent'
                            ? subSentAt
                              ? `Already Sent · Original dispatch: ${new Date(subSentAt).toLocaleString('en-IN')} (no new email sent)`
                              : 'Already Sent previously (no new email sent)'
                            : subStatus === 'Duplicate Suppressed'
                            ? `Duplicate Suppressed (no new email sent)${subError ? ` · ${subError}` : ''}`
                            : subError
                            ? `Error: ${subError}`
                            : subStatus === 'Pending'
                            ? 'Dispatch in progress...'
                            : 'Not sent for this abstract instance'}
                        </div>
                        {canRetrySub && (
                          <button
                            type="button"
                            disabled={retryingEmailEventId === subId}
                            onClick={() =>
                              handleRetryOrSendEmail({
                                eventId: subId,
                                eventType: 'abstract_confirmation',
                                registration: linkedReg,
                                abstract: liveSelectedAbs,
                              })
                            }
                            className="px-2.5 py-1 rounded bg-purple-600 hover:bg-purple-700 text-white text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <RefreshCw className={`w-3 h-3 ${retryingEmailEventId === subId ? 'animate-spin' : ''}`} />
                            <span>
                              {subStatus === 'Failed' ? 'Retry Email' : 'Send Email'}
                            </span>
                          </button>
                        )}
                      </div>

                      <div className="bg-white p-3 rounded-lg border border-slate-200 space-y-1.5">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="font-semibold text-slate-800">
                            Consolidated Acceptance &amp; Allocation Email (+ PDF)
                          </span>
                          <div className="flex items-center gap-1 flex-wrap">
                            {isAccepted && (
                              <span
                                className={`px-1.5 py-0.5 rounded-full text-[9.5px] font-bold uppercase ${
                                  accComm.pdfStatus === 'PDF Generated'
                                    ? 'bg-indigo-100 text-indigo-800'
                                    : accComm.pdfStatus === 'PDF Failed'
                                    ? 'bg-red-100 text-red-800'
                                    : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                {accComm.pdfStatus}
                              </span>
                            )}
                            <span
                              className={`px-2 py-0.5 rounded-full text-[9.5px] font-bold uppercase ${
                                accComm.emailStatus === 'Email Sent'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : accComm.emailStatus === 'Already Sent'
                                  ? 'bg-sky-100 text-sky-800'
                                  : accComm.emailStatus === 'Duplicate Suppressed'
                                  ? 'bg-orange-100 text-orange-800'
                                  : accComm.emailStatus === 'Email Failed'
                                  ? 'bg-red-100 text-red-800'
                                  : accComm.emailStatus === 'Pending'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-slate-100 text-slate-500'
                              }`}
                            >
                              {accComm.emailStatus}
                            </span>
                            {accComm.retryAvailable && (
                              <span className="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold uppercase bg-amber-100 text-amber-900">
                                Retry Available
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="text-[10px] text-slate-500 space-y-0.5">
                          <div>
                            {accComm.emailStatus === 'Email Sent' && accComm.sentAt
                              ? `Sent: ${new Date(accComm.sentAt).toLocaleString('en-IN')}`
                              : accComm.emailStatus === 'Already Sent'
                              ? accComm.sentAt
                                ? `Already Sent · Original dispatch: ${new Date(accComm.sentAt).toLocaleString('en-IN')} (no new email sent)`
                                : 'Already Sent previously (no new email sent)'
                              : accComm.emailStatus === 'Duplicate Suppressed'
                              ? `Duplicate Suppressed (no new email sent)${
                                  accComm.errorText ? ` · ${accComm.errorText}` : ''
                                }`
                              : accComm.errorText
                              ? `Error: ${accComm.errorText}`
                              : isAccepted
                              ? 'Consolidated acceptance PDF & email queued for delivery'
                              : 'Dispatched automatically when abstract is approved & allocated'}
                          </div>
                          {isAccepted && liveSelectedAbs.presentationAllocationId && (
                            <div className="text-slate-600">
                              Includes Presentation ID{' '}
                              <strong className="font-mono text-indigo-900">
                                {liveSelectedAbs.presentationAllocationId}
                              </strong>{' '}
                              ({getOfficialAllocationCategory(liveSelectedAbs) || 'Allocated'})
                            </div>
                          )}
                        </div>
                        {isAccepted &&
                          accComm.emailStatus !== 'Email Sent' &&
                          accComm.emailStatus !== 'Already Sent' &&
                          accComm.emailStatus !== 'Duplicate Suppressed' && (
                          <button
                            type="button"
                            disabled={retryingEmailEventId === accId}
                            onClick={() =>
                              handleRetryOrSendEmail({
                                eventId: accId,
                                eventType: 'abstract_acceptance',
                                registration: linkedReg,
                                abstract: liveSelectedAbs,
                              })
                            }
                            className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <RefreshCw className={`w-3 h-3 ${retryingEmailEventId === accId ? 'animate-spin' : ''}`} />
                            <span>
                              {accComm.emailStatus === 'Email Failed' ||
                              accComm.pdfStatus === 'PDF Failed'
                                ? 'Retry Acceptance Email'
                                : 'Send Acceptance Email'}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Review notes input (editable prior to final approval) */}
              {liveSelectedAbs.status !== 'Accepted' && (
                <div className="space-y-1">
                  <label className="font-bold text-slate-700 text-[11px] uppercase">
                    Reviewer Notes / Feedback
                  </label>
                  <textarea
                    rows={2}
                    disabled={processingAction}
                    value={actionRemarks}
                    onChange={(e) => setActionRemarks(e.target.value)}
                    placeholder="Enter evaluation remarks for acceptance letter or feedback..."
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-lg text-xs outline-none focus:border-purple-500 disabled:opacity-50"
                  />
                </div>
              )}

              {/* Status Update & Document Action Buttons */}
              <div className="pt-2 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap gap-2">
                  {liveSelectedAbs.status !== 'Accepted' && liveSelectedAbs.status !== 'Rejected' && (
                    <>
                      <button
                        type="button"
                        disabled={processingAction}
                        onClick={handleRequestApproveAndAllocate}
                        className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs uppercase tracking-wider rounded-lg flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Approve &amp; Allocate</span>
                      </button>

                      {liveSelectedAbs.status !== 'Under Review' && (
                        <button
                          type="button"
                          disabled={processingAction}
                          onClick={() => handleUpdateAbstractStatus('Under Review')}
                          className="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs uppercase tracking-wider rounded-lg flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <Clock className="w-3.5 h-3.5" />
                          <span>Mark Under Review</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={processingAction}
                        onClick={() => handleUpdateAbstractStatus('Rejected')}
                        className="px-3.5 py-1.5 bg-red-600 hover:bg-red-700 text-white font-bold text-xs uppercase tracking-wider rounded-lg flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Reject</span>
                      </button>
                    </>
                  )}

                  {liveSelectedAbs.status === 'Rejected' && (
                    <button
                      type="button"
                      disabled={processingAction}
                      onClick={() => handleUpdateAbstractStatus('Under Review')}
                      className="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs uppercase tracking-wider rounded-lg flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <Clock className="w-3.5 h-3.5" />
                      <span>Re-open Under Review</span>
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const linkedReg = getLinkedRegistrationForAbstract(liveSelectedAbs);
                      openPdfPreview({
                        title: 'Abstract Submission Acknowledgement PDF',
                        subtitle: `${liveSelectedAbs.id} · ${liveSelectedAbs.presentingAuthor?.fullName || liveSelectedAbs.presentingAuthor?.name || ''}`,
                        build: () => createAbstractSubmissionAckPreviewUrl(liveSelectedAbs, linkedReg),
                        onDownload: () => generateSubmissionReceiptPDF(liveSelectedAbs, linkedReg),
                      });
                    }}
                    className="px-2.5 py-1.5 bg-purple-100 hover:bg-purple-200 text-purple-800 text-xs font-semibold rounded-lg flex items-center gap-1 cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>Preview Ack</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const linkedReg = getLinkedRegistrationForAbstract(liveSelectedAbs);
                      generateSubmissionReceiptPDF(liveSelectedAbs, linkedReg);
                    }}
                    className="px-2.5 py-1.5 bg-white hover:bg-purple-50 text-purple-700 border border-purple-200 text-xs font-semibold rounded-lg flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Ack PDF</span>
                  </button>

                  {liveSelectedAbs.status === 'Accepted' && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          const linkedReg = getLinkedRegistrationForAbstract(liveSelectedAbs);
                          openPdfPreview({
                            title: 'Consolidated Abstract Acceptance & Presentation Allocation PDF',
                            subtitle: `${liveSelectedAbs.id}${liveSelectedAbs.presentationAllocationId ? ` · ${liveSelectedAbs.presentationAllocationId}` : ''} · ${liveSelectedAbs.presentingAuthor?.fullName || liveSelectedAbs.presentingAuthor?.name || ''}`,
                            build: () => createAbstractAcceptanceLetterPreviewUrl(liveSelectedAbs, linkedReg),
                            onDownload: () => generateAcceptanceLetterPDF(liveSelectedAbs, linkedReg),
                          });
                        }}
                        className="px-2.5 py-1.5 bg-purple-600 hover:bg-purple-700 text-white text-xs font-semibold rounded-lg flex items-center gap-1 cursor-pointer"
                      >
                        <Award className="w-3.5 h-3.5" />
                        <span>Preview Acceptance PDF</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const linkedReg = getLinkedRegistrationForAbstract(liveSelectedAbs);
                          generateAcceptanceLetterPDF(liveSelectedAbs, linkedReg);
                        }}
                        className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg flex items-center gap-1 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Acceptance PDF</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL: PAYMENT PROOF ATTACHMENT VIEWER */}
      {/* ===================================================================== */}
      {previewProofReg && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto">
          <div className="bg-white max-w-3xl w-full rounded-2xl shadow-2xl overflow-hidden border border-slate-200 animate-in fade-in zoom-in-95 duration-150 flex flex-col max-h-[92vh]">
            {/* Header */}
            <div className="p-4 sm:p-5 bg-[#0B112C] text-white flex items-center justify-between shrink-0">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <span className="text-[10px] uppercase font-bold text-cyan-300 font-mono tracking-wider">
                    Payment Proof Verification
                  </span>
                  <span className="font-mono text-[11px] font-bold text-purple-200 bg-purple-900/60 px-2 py-0.5 rounded border border-purple-500/40">
                    {previewProofReg.registrationId || previewProofReg.id}
                  </span>
                </div>
                <h3 className="text-sm sm:text-base font-bold font-heading line-clamp-1">
                  {previewProofReg.fullName} · {previewProofReg.institution}
                </h3>
              </div>
              <button
                onClick={() => setPreviewProofReg(null)}
                className="p-1.5 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-white cursor-pointer"
                title="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Subheader Metadata Strip */}
            <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 text-xs grid grid-cols-2 sm:grid-cols-4 gap-3 shrink-0">
              <div>
                <span className="text-[10px] uppercase text-slate-400 font-semibold block">Transaction Ref (UTR)</span>
                <strong className="font-mono text-purple-900 text-xs break-all">{previewProofReg.transactionReference}</strong>
              </div>
              <div>
                <span className="text-[10px] uppercase text-slate-400 font-semibold block">Registration Fee</span>
                <strong className="font-mono text-slate-900 text-xs">₹{previewProofReg.paymentAmount || previewProofReg.amount || 2000}</strong>
              </div>
              <div>
                <span className="text-[10px] uppercase text-slate-400 font-semibold block">Attachment Name</span>
                <span className="truncate block font-mono text-slate-700 text-[11px]" title={previewProofReg.paymentProofName || 'Receipt file'}>
                  {previewProofReg.paymentProofName || 'Receipt file'}
                </span>
              </div>
              <div>
                <span className="text-[10px] uppercase text-slate-400 font-semibold block">Payment Status</span>
                <span
                  className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                    previewProofReg.paymentStatus === 'Verified'
                      ? 'bg-emerald-100 text-emerald-800'
                      : previewProofReg.paymentStatus === 'Rejected'
                      ? 'bg-red-100 text-red-800'
                      : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  {previewProofReg.paymentStatus}
                </span>
              </div>
            </div>

            {/* Duplicate UTR Warning Banner inside Payment Proof Modal */}
            {(() => {
              const proofConflicts = getConflictingRegistrationsForRecord(
                previewProofReg,
                registrations,
                duplicateUtrAnalysis
              );
              if (proofConflicts.length === 0) return null;
              return (
                <div className="px-5 py-2.5 bg-red-50 border-b border-red-200 flex items-start gap-2 text-xs text-red-900 shrink-0">
                  <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <div className="leading-snug">
                    <strong className="uppercase text-[11px]">Duplicate UTR Warning:</strong>{' '}
                    Transaction reference{' '}
                    <span className="font-mono font-bold">{previewProofReg.transactionReference}</span>{' '}
                    is also recorded on{' '}
                    <span className="font-mono font-bold">
                      {proofConflicts
                        .map((c) => `${c.registrationId || c.id} (${c.fullName}, ${c.paymentStatus})`)
                        .join('; ')}
                    </span>
                    . Direct verification is blocked unless an Authorised Exception is logged.
                  </div>
                </div>
              );
            })()}

            {/* Viewer Body */}
            <div className="p-4 sm:p-6 overflow-y-auto flex-1 flex flex-col justify-center">
              {(() => {
                const proofData = previewProofReg.paymentProofData || previewProofReg.paymentProofUrl;
                const hasValid = isProofValid(previewProofReg) && !!proofData;

                if (!hasValid || !proofData) {
                  return (
                    <div className="p-6 bg-amber-50/80 rounded-xl border border-amber-200 text-center space-y-3 max-w-lg mx-auto my-auto">
                      <div className="w-12 h-12 rounded-full bg-amber-100 text-amber-700 flex items-center justify-center mx-auto">
                        <AlertTriangle className="w-6 h-6" />
                      </div>
                      <div className="space-y-1">
                        <h4 className="text-sm font-bold text-amber-900">
                          Payment Proof Attachment Unavailable
                        </h4>
                        <p className="text-xs text-amber-800 leading-relaxed">
                          {!proofData
                            ? 'No payment proof file was attached to this registration record.'
                            : proofData.includes('...[secured]')
                            ? 'This registration was submitted in an earlier test session where proof data was saved in a truncated placeholder format.'
                            : 'Payment proof not uploaded or storage reference unavailable.'}
                        </p>
                      </div>
                      <div className="p-3 bg-white/90 rounded-lg border border-amber-200/70 text-left text-xs space-y-1 text-slate-600">
                        <div><strong>Participant:</strong> {previewProofReg.fullName} ({previewProofReg.email})</div>
                        <div><strong>Transaction UTR:</strong> <span className="font-mono text-purple-900 font-bold">{previewProofReg.transactionReference}</span></div>
                        <div><strong>Fee Amount:</strong> ₹{previewProofReg.paymentAmount || previewProofReg.amount || 2000}</div>
                        <div><strong>File Reference:</strong> {previewProofReg.paymentProofName || 'None recorded'}</div>
                      </div>
                      <p className="text-[11px] text-slate-500 italic">
                        Tip: You may audit the transaction in your bank portal using the UTR reference above or contact the participant directly.
                      </p>
                    </div>
                  );
                }

                const isPdf =
                  proofData.startsWith('data:application/pdf') ||
                  (previewProofReg.paymentProofName &&
                    previewProofReg.paymentProofName.toLowerCase().endsWith('.pdf'));

                if (isPdf) {
                  return (
                    <div className="w-full h-[55vh] rounded-xl overflow-hidden border border-slate-200 bg-slate-100">
                      <iframe
                        src={proofData}
                        title={`Payment Proof PDF - ${previewProofReg.transactionReference}`}
                        className="w-full h-full border-0"
                      />
                    </div>
                  );
                }

                return (
                  <div className="flex items-center justify-center p-3 bg-slate-100/80 rounded-xl border border-slate-200 overflow-auto max-h-[60vh]">
                    <img
                      src={proofData}
                      alt={`Payment Proof Receipt - ${previewProofReg.transactionReference}`}
                      className="max-w-full max-h-[55vh] object-contain rounded-lg shadow-sm"
                    />
                  </div>
                );
              })()}
            </div>

            {/* Footer Actions */}
            <div className="p-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2">
                {isProofValid(previewProofReg) && (
                  <>
                    <button
                      type="button"
                      onClick={() => handleDownloadProof(previewProofReg)}
                      className="px-3 py-1.5 bg-purple-700 hover:bg-purple-800 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer shadow-xs"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download Receipt</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleOpenProofNewTab(previewProofReg)}
                      className="px-3 py-1.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Open in New Tab</span>
                    </button>
                  </>
                )}
              </div>

              <div className="flex items-center gap-2">
                {previewProofReg.paymentStatus !== 'Verified' && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = previewProofReg;
                      setPreviewProofReg(null);
                      handleVerifyPayment(target);
                    }}
                    className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold uppercase tracking-wider flex items-center gap-1 cursor-pointer shadow-xs"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Verify Payment</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setPreviewProofReg(null)}
                  className="px-4 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-700 font-semibold rounded-lg text-xs cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 2B: AUTHORISED DUPLICATE UTR VERIFICATION EXCEPTION */}
      {/* ===================================================================== */}
      {duplicateExceptionTarget && (
        <div className="fixed inset-0 z-[60] bg-black/65 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white max-w-xl w-full rounded-2xl shadow-2xl border border-red-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="p-4 sm:p-5 bg-red-900 text-white flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-xl bg-red-800/90 border border-red-600/70 flex items-center justify-center shrink-0 mt-0.5">
                  <AlertTriangle className="w-5 h-5 text-amber-300" />
                </div>
                <div>
                  <span className="text-[10px] uppercase font-bold tracking-wider text-red-200 block">
                    Direct Verification Blocked · Duplicate UTR Guard
                  </span>
                  <h3 className="text-base font-bold font-heading">
                    Authorised Duplicate UTR Exception Required
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDuplicateExceptionTarget(null);
                  setDuplicateExceptionConfirmed(false);
                  setDuplicateExceptionReason('');
                }}
                className="p-1.5 hover:bg-red-800 rounded-lg text-red-200 hover:text-white cursor-pointer"
                title="Cancel"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 space-y-1.5 text-red-950">
                <p className="leading-relaxed">
                  Registration{' '}
                  <strong className="font-mono">
                    {duplicateExceptionTarget.reg.registrationId || duplicateExceptionTarget.reg.id}
                  </strong>{' '}
                  (<strong>{formatParticipantDisplayName(duplicateExceptionTarget.reg)}</strong>) uses Transaction Reference{' '}
                  <strong className="font-mono bg-white px-1.5 py-0.5 rounded border border-red-200">
                    {duplicateExceptionTarget.reg.transactionReference}
                  </strong>
                  , which already exists on{' '}
                  <strong>{duplicateExceptionTarget.conflicts.length}</strong> other registration record
                  {duplicateExceptionTarget.conflicts.length === 1 ? '' : 's'}.
                </p>
                <p className="text-[11px] text-red-800">
                  To protect payment integrity, this record cannot be verified normally. Proceed ONLY if you have confirmed a legitimate institutional exception (e.g., a verified bulk bank transfer covering multiple delegates).
                </p>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                  Conflicting Registration Record(s)
                </div>
                <div className="max-h-40 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl bg-slate-50/70">
                  {duplicateExceptionTarget.conflicts.map((conflict) => (
                    <div
                      key={conflict.id}
                      className="p-2.5 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="space-y-0.5">
                        <div className="font-semibold text-slate-900">
                          <span className="font-mono text-purple-800">
                            {conflict.registrationId || conflict.id}
                          </span>{' '}
                          · {conflict.fullName}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {conflict.email} · Fee: ₹{conflict.paymentAmount || conflict.amount || 2000} · UTR:{' '}
                          <span className="font-mono">{conflict.transactionReference}</span>
                        </div>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          conflict.paymentStatus === 'Verified'
                            ? 'bg-emerald-100 text-emerald-800'
                            : conflict.paymentStatus === 'Rejected'
                            ? 'bg-red-100 text-red-800'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {conflict.paymentStatus}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <label className="flex items-start gap-2.5 p-3 rounded-xl border border-amber-200 bg-amber-50/70 cursor-pointer">
                <input
                  type="checkbox"
                  checked={duplicateExceptionConfirmed}
                  onChange={(e) => setDuplicateExceptionConfirmed(e.target.checked)}
                  className="mt-0.5 accent-red-700 w-4 h-4 shrink-0"
                />
                <span className="text-[11.5px] font-medium text-amber-950 leading-snug">
                  I confirm as an authorised Organising Secretary that I have independently verified the bank statement and explicitly authorise approving this registration despite the duplicate UTR.
                </span>
              </label>

              <div className="space-y-1">
                <label className="font-bold text-slate-700 text-[11px] uppercase block">
                  Mandatory Exception Justification (Logged to Audit Trail) <span className="text-red-600">*</span>
                </label>
                <textarea
                  rows={3}
                  value={duplicateExceptionReason}
                  onChange={(e) => setDuplicateExceptionReason(e.target.value)}
                  placeholder="Enter verified bank audit justification (minimum 10 characters, e.g., Verified single institutional NEFT covering 2 delegates)..."
                  className="w-full p-2.5 bg-white border border-slate-300 rounded-lg text-xs outline-none focus:border-red-500 focus:ring-2 focus:ring-red-500/15"
                />
                <span className="text-[10.5px] text-slate-500 block">
                  {duplicateExceptionReason.trim().length < 10
                    ? `Enter at least ${10 - duplicateExceptionReason.trim().length} more character(s) to enable exception approval.`
                    : 'Justification ready — will be permanently recorded in Admin Audit Logs and Registration Remarks.'}
                </span>
              </div>

              <div className="pt-2 border-t border-slate-200 flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={processingAction}
                  onClick={() => {
                    setDuplicateExceptionTarget(null);
                    setDuplicateExceptionConfirmed(false);
                    setDuplicateExceptionReason('');
                  }}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-lg text-xs cursor-pointer"
                >
                  Cancel Verification
                </button>
                <button
                  type="button"
                  disabled={
                    processingAction ||
                    !duplicateExceptionConfirmed ||
                    duplicateExceptionReason.trim().length < 10
                  }
                  onClick={() => {
                    if (!duplicateExceptionTarget) return;
                    void handleVerifyPayment(duplicateExceptionTarget.reg, {
                      approved: true,
                      reason: duplicateExceptionReason.trim(),
                      conflictingRegistrationIds: duplicateExceptionTarget.conflicts.map(
                        (c) => c.registrationId || c.id
                      ),
                    });
                  }}
                  className="px-4 py-2 bg-red-700 hover:bg-red-800 text-white font-bold rounded-lg text-xs uppercase tracking-wider inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shadow-xs"
                >
                  <Shield className="w-3.5 h-3.5" />
                  <span>{processingAction ? 'Authorising...' : 'Authorise Exception & Verify'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 3: DELETE REGISTRATION CONFIRMATION */}
      {/* ===================================================================== */}
      {regToDelete && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white max-w-md w-full rounded-2xl shadow-2xl p-6 border border-slate-200 space-y-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="w-12 h-12 rounded-full bg-red-100 text-red-600 flex items-center justify-center mx-auto">
              <AlertTriangle className="w-6 h-6" />
            </div>

            <div className="text-center space-y-1">
              <h3 className="text-base font-bold text-slate-900 font-heading">
                Delete Registration Record?
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Are you sure you want to delete the registration for <strong>{regToDelete.fullName}</strong> ({regToDelete.registrationId || regToDelete.id})?
              </p>
            </div>

            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-600 space-y-1">
              <p>
                <strong>Notice:</strong> The sequential sequence counter will <strong>never</strong> be decremented or reused.
              </p>
              {regToDelete.linkedAbstractId && (
                <div className="pt-2 text-amber-800">
                  <label className="flex items-center gap-2 cursor-pointer font-semibold">
                    <input
                      type="checkbox"
                      checked={deleteBothLinked}
                      onChange={(e) => setDeleteBothLinked(e.target.checked)}
                      className="rounded text-purple-600"
                    />
                    <span>Also delete linked Abstract ({regToDelete.linkedAbstractId})</span>
                  </label>
                </div>
              )}
            </div>

            <div className="flex gap-2 pt-2">
              <button
                onClick={() => setRegToDelete(null)}
                className="flex-1 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-lg text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                disabled={processingAction}
                onClick={confirmDeleteRegistration}
                className="flex-1 py-2 bg-red-600 hover:bg-red-700 text-white font-bold rounded-lg text-xs cursor-pointer disabled:opacity-50"
              >
                Confirm Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 4: DELETE ABSTRACT CONFIRMATION */}
      {/* ===================================================================== */}
      {absToDelete && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white max-w-md w-full rounded-2xl shadow-2xl p-6 border border-slate-200 space-y-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="w-12 h-12 rounded-full bg-red-100 text-red-600 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>

            <div className="text-center space-y-1">
              <h3 className="text-base font-bold text-slate-900 font-heading">
                Delete Abstract Submission?
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Delete abstract <strong>{absToDelete.id}</strong> ("{absToDelete.title}")?
              </p>
            </div>

            <div className="p-3 bg-purple-50 border border-purple-200 rounded-lg text-xs text-purple-900 leading-relaxed">
              <strong>Automatic Unlinking:</strong> The linked registration ({absToDelete.registrationId}) will be unlinked and reset to allow the delegate to submit a fresh replacement abstract.
            </div>

            <div className="flex gap-2 pt-2">
              <button
                onClick={() => setAbsToDelete(null)}
                className="flex-1 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-lg text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                disabled={processingAction}
                onClick={confirmDeleteAbstract}
                className="flex-1 py-2 bg-red-600 hover:bg-red-700 text-white font-bold rounded-lg text-xs cursor-pointer disabled:opacity-50"
              >
                Confirm Delete
              </button>
            </div>
          </div>
        </div>
      )}
      {/* ===================================================================== */}
      {/* MODAL 5: OFFICIAL PDF DOCUMENT PREVIEWER */}
      {/* ===================================================================== */}
      {pdfPreview && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5">
          <div className="bg-white max-w-4xl w-full rounded-2xl shadow-2xl overflow-hidden border border-slate-200 animate-in fade-in zoom-in-95 duration-150 flex flex-col h-[90vh]">
            <div className="p-4 sm:p-5 bg-[#0B112C] text-white flex items-center justify-between shrink-0 gap-3">
              <div className="min-w-0">
                <span className="text-[10px] uppercase font-bold text-cyan-300 font-mono tracking-wider block">
                  Institutional PDF Preview
                </span>
                <h3 className="text-sm sm:text-base font-bold font-heading truncate">
                  {pdfPreview.title}
                </h3>
                <p className="text-xs text-slate-300 truncate">{pdfPreview.subtitle}</p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={pdfPreview.onDownload}
                  className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download PDF</span>
                </button>
                <button
                  type="button"
                  onClick={closePdfPreview}
                  className="p-1.5 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-white cursor-pointer"
                  title="Close Preview"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 bg-slate-100 p-3 sm:p-4 overflow-hidden">
              <iframe
                src={pdfPreview.url}
                title={pdfPreview.title}
                className="w-full h-full rounded-xl border border-slate-300 bg-white shadow-inner"
              />
            </div>

            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-500 shrink-0">
              <span className="font-mono truncate">{pdfPreview.filename}</span>
              <button
                type="button"
                onClick={closePdfPreview}
                className="px-4 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-700 font-semibold rounded-lg cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 6: SIDE-BY-SIDE DUPLICATE COMPARISON MODAL */}
      {/* ===================================================================== */}
      <DuplicateComparisonModal
        target={comparisonTarget}
        onClose={() => setComparisonTarget(null)}
        onInspectRegistration={(reg) => {
          setSelectedReg(reg);
          setActionRemarks(reg.adminRemarks || '');
        }}
        onInspectAbstract={(abs) => openAbstractReviewModal(abs)}
      />

      {/* ===================================================================== */}
      {/* MODAL 7: BULK APPROVAL / REJECTION CONFIRMATION */}
      {/* ===================================================================== */}
      <BulkActionConfirmModal
        config={bulkConfirmConfig}
        remarks={bulkActionRemarks}
        onRemarksChange={setBulkActionRemarks}
        isProcessing={bulkProcessing}
        progressText={bulkProgressText}
        onCancel={() => {
          if (!bulkProcessing) {
            setBulkConfirmConfig(null);
            setBulkActionRemarks('');
          }
        }}
        onConfirm={executeBulkConfirmedAction}
      />

      {/* ===================================================================== */}
      {/* MODAL 8: OFFICIAL PRESENTATION ALLOCATION ID WORKFLOW */}
      {/* ===================================================================== */}
      {liveAllocationModalAbs && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white max-w-2xl w-full rounded-2xl shadow-2xl overflow-hidden border border-slate-200 animate-in fade-in zoom-in-95 duration-150">
            <div className="p-5 bg-[#0B112C] text-white flex items-center justify-between gap-3">
              <div className="min-w-0">
                <span className="text-[10px] uppercase font-bold text-cyan-300 font-mono tracking-wider block">
                  Official Presentation Allocation · {liveAllocationModalAbs.id}
                </span>
                <h3 className="text-base font-bold font-heading truncate">
                  {liveAllocationModalAbs.title}
                </h3>
              </div>
              <button
                type="button"
                disabled={allocationConfirming || allocationEmailSending}
                onClick={closeOfficialAllocationModal}
                aria-label="Close Official Presentation Allocation modal"
                className="p-1 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-white cursor-pointer disabled:opacity-40"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs max-h-[80vh] overflow-y-auto">
              {/* Abstract & Read-Only Participant Preference Summary */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-4 bg-slate-50 rounded-xl border border-slate-200">
                <div>
                  <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                    Abstract ID (Permanent)
                  </span>
                  <strong className="font-mono text-purple-800">{liveAllocationModalAbs.id}</strong>
                </div>
                <div>
                  <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                    Linked Registration ID
                  </span>
                  <strong className="font-mono text-slate-800">
                    {liveAllocationModalAbs.registrationId || 'Not Linked'}
                  </strong>
                </div>
                <div>
                  <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                    Presenting Author
                  </span>
                  <strong className="text-slate-900 block">
                    {liveAllocationModalAbs.presentingAuthor?.fullName ||
                      liveAllocationModalAbs.presentingAuthor?.name ||
                      '—'}
                  </strong>
                  <span className="text-[11px] text-slate-500">
                    {liveAllocationModalAbs.presentingAuthor?.email || '—'}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                    Abstract Review Status
                  </span>
                  <span
                    className={`inline-block mt-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                      liveAllocationModalAbs.status === 'Accepted'
                        ? 'bg-emerald-100 text-emerald-800'
                        : liveAllocationModalAbs.status === 'Rejected'
                        ? 'bg-red-100 text-red-800'
                        : liveAllocationModalAbs.status === 'Under Review'
                        ? 'bg-blue-100 text-blue-800'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {liveAllocationModalAbs.status}
                  </span>
                </div>
                <div className="sm:col-span-2 pt-2 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                      Participant Presentation Preference (Read-Only)
                    </span>
                    <strong className="text-slate-800">
                      {liveAllocationModalAbs.presentationPreference ||
                        liveAllocationModalAbs.presentationType ||
                        'Not Specified'}
                    </strong>
                  </div>
                  <span className="px-2 py-0.5 rounded bg-slate-200/70 text-slate-600 text-[10px] font-semibold">
                    Submitted Reference Only
                  </span>
                </div>
              </div>

              {allocationModalFeedback && (
                <div
                  className={`p-3 rounded-xl border text-xs leading-relaxed flex items-start gap-2 ${
                    allocationModalFeedback.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : allocationModalFeedback.type === 'warning'
                      ? 'bg-amber-50 border-amber-200 text-amber-900'
                      : 'bg-red-50 border-red-200 text-red-900'
                  }`}
                >
                  {allocationModalFeedback.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle
                      className={`w-4 h-4 shrink-0 mt-0.5 ${
                        allocationModalFeedback.type === 'warning'
                          ? 'text-amber-600'
                          : 'text-red-600'
                      }`}
                    />
                  )}
                  <span>{allocationModalFeedback.text}</span>
                </div>
              )}

              {/* Active Official Allocation vs Not Allocated Panel */}
              {isAbstractOfficiallyAllocated(liveAllocationModalAbs) ? (
                <div className="p-4 bg-indigo-50/70 rounded-xl border border-indigo-200 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <span className="text-[10px] uppercase font-bold text-indigo-700 tracking-wider block">
                        Official Presentation Allocation ID (Active)
                      </span>
                      <div className="text-xl font-extrabold font-mono text-[#0B112C] tracking-tight mt-0.5">
                        {liveAllocationModalAbs.presentationAllocationId}
                      </div>
                      <div className="text-xs font-semibold text-purple-900 mt-0.5">
                        {getOfficialAllocationCategory(liveAllocationModalAbs)}
                      </div>
                    </div>
                    <span className="px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200 text-[10px] font-bold uppercase inline-flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Active Allocation</span>
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 p-3 bg-white rounded-lg border border-indigo-100 text-[11px]">
                    <div>
                      <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                        Allocated On
                      </span>
                      <strong className="text-slate-800">
                        {liveAllocationModalAbs.allocationCreatedAt
                          ? new Date(liveAllocationModalAbs.allocationCreatedAt).toLocaleString('en-IN')
                          : 'Recorded'}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                        Allocated By
                      </span>
                      <strong className="text-slate-800">
                        {liveAllocationModalAbs.allocationCreatedBy || 'org.secy.cp@srmist.edu.in'}
                      </strong>
                    </div>
                    {(() => {
                      const allocMailState = resolveAllocationModalEmailState(liveAllocationModalAbs);
                      return (
                        <div className="sm:col-span-2 pt-1.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <span className="text-[10px] uppercase text-slate-400 font-semibold block">
                              Allocation Confirmation Email Status
                            </span>
                            <span className="text-slate-600">
                              {formatAllocationModalEmailDescription(allocMailState)}
                            </span>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                              allocMailState.status === 'Sent'
                                ? 'bg-emerald-100 text-emerald-800'
                                : allocMailState.status === 'Already Sent'
                                ? 'bg-sky-100 text-sky-800'
                                : allocMailState.status === 'Duplicate Suppressed'
                                ? 'bg-orange-100 text-orange-800'
                                : allocMailState.status === 'Failed'
                                ? 'bg-red-100 text-red-800'
                                : allocMailState.status === 'Not Sent'
                                ? 'bg-slate-100 text-slate-600'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {allocMailState.status}
                          </span>
                        </div>
                      );
                    })()}
                  </div>

                  {/* Explicit 4 Action Controls */}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const linkedReg = getLinkedRegistrationForAbstractRecord(
                          liveAllocationModalAbs,
                          registrations
                        );
                        openPdfPreview({
                          title: 'Presentation Allocation Confirmation PDF',
                          subtitle: `${liveAllocationModalAbs.presentationAllocationId} · ${liveAllocationModalAbs.id}`,
                          build: () =>
                            createPresentationAllocationPreviewUrl(
                              liveAllocationModalAbs,
                              linkedReg
                            ),
                          onDownload: () =>
                            generatePresentationAllocationPDF(liveAllocationModalAbs, linkedReg),
                        });
                      }}
                      className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>View / Preview PDF</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        const linkedReg = getLinkedRegistrationForAbstractRecord(
                          liveAllocationModalAbs,
                          registrations
                        );
                        generatePresentationAllocationPDF(liveAllocationModalAbs, linkedReg);
                      }}
                      className="px-3 py-1.5 bg-white hover:bg-indigo-50 text-indigo-800 border border-indigo-300 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download Allocation PDF</span>
                    </button>

                    {(() => {
                      const allocMailState = resolveAllocationModalEmailState(liveAllocationModalAbs);
                      const isPostApprovalCategoryCorrection =
                        Array.isArray(liveAllocationModalAbs.allocationHistory) &&
                        liveAllocationModalAbs.allocationHistory.length > 1;
                      const canTriggerAllocationMail =
                        allocMailState.status !== 'Already Sent' &&
                        allocMailState.status !== 'Duplicate Suppressed' &&
                        (isPostApprovalCategoryCorrection || allocMailState.status !== 'Sent');
                      if (!canTriggerAllocationMail) return null;
                      return (
                        <button
                          type="button"
                          disabled={allocationConfirming || allocationEmailSending}
                          onClick={() => handleResendAllocationEmail(liveAllocationModalAbs)}
                          className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <Mail className="w-3.5 h-3.5" />
                          <span>
                            {allocationEmailSending
                              ? 'Sending Email...'
                              : isPostApprovalCategoryCorrection
                              ? allocMailState.status === 'Failed'
                                ? 'Retry Allocation Email'
                                : 'Resend Allocation Email'
                              : allocMailState.status === 'Failed'
                              ? 'Retry Acceptance Email'
                              : 'Send Acceptance Email'}
                          </span>
                        </button>
                      );
                    })()}

                    {!allocationConfirmChangeStep && liveAllocationModalAbs.status !== 'Rejected' && (
                      <button
                        type="button"
                        disabled={allocationConfirming || allocationEmailSending}
                        onClick={() => {
                          setAllocationConfirmChangeStep(true);
                          setAllocationCategoryChoice('');
                          setAllocationChangeReason('');
                          setAllocationModalFeedback(null);
                        }}
                        className="px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Change Allocation</span>
                      </button>
                    )}
                  </div>

                  {/* Category Change Confirmation Flow */}
                  {allocationConfirmChangeStep && (
                    <div className="p-4 bg-white rounded-xl border border-amber-300 space-y-3">
                      <div className="flex items-start gap-2 text-amber-950">
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        <div className="text-[11px] leading-relaxed">
                          <strong>Confirm Official Category Change:</strong> Changing from{' '}
                          <strong>{liveAllocationModalAbs.officialAllocationCategory}</strong> will
                          mark{' '}
                          <span className="font-mono font-bold">
                            {liveAllocationModalAbs.presentationAllocationId}
                          </span>{' '}
                          as <strong>Superseded</strong> (never reused), issue a new sequential
                          Allocation ID for the new category, generate an updated PDF, and send a
                          fresh confirmation email.
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="text-[10px] uppercase font-bold text-slate-700 block mb-1">
                            New Official Category
                          </label>
                          <select
                            aria-label="Select new official presentation category"
                            value={allocationCategoryChoice}
                            onChange={(e) => setAllocationCategoryChoice(e.target.value)}
                            className="w-full p-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-medium text-slate-900 outline-none focus:border-purple-600"
                          >
                            <option value="">-- Select New Category --</option>
                            {OFFICIAL_ALLOCATION_CATEGORIES.filter(
                              (cat) => cat !== liveAllocationModalAbs.officialAllocationCategory
                            ).map((cat) => (
                              <option key={cat} value={cat}>
                                {cat}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="text-[10px] uppercase font-bold text-slate-700 block mb-1">
                            Change Reason (Optional)
                          </label>
                          <input
                            type="text"
                            value={allocationChangeReason}
                            onChange={(e) => setAllocationChangeReason(e.target.value)}
                            placeholder="e.g., Scientific Committee slot reassignment"
                            className="w-full p-2 bg-slate-50 border border-slate-300 rounded-lg text-xs outline-none focus:border-purple-600"
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={allocationConfirming || allocationEmailSending}
                          onClick={() => {
                            setAllocationConfirmChangeStep(false);
                            setAllocationCategoryChoice('');
                            setAllocationChangeReason('');
                          }}
                          className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold cursor-pointer"
                        >
                          Cancel Change
                        </button>
                        <button
                          type="button"
                          disabled={
                            !allocationCategoryChoice ||
                            allocationConfirming ||
                            allocationEmailSending
                          }
                          onClick={handleConfirmOfficialAllocation}
                          className="px-3.5 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-bold uppercase tracking-wider inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          {allocationConfirming || allocationEmailSending ? (
                            <>
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                              <span>
                                {allocationConfirming ? 'Generating New ID...' : 'Sending Email...'}
                              </span>
                            </>
                          ) : (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              <span>Confirm Category Change &amp; Send Email</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="p-4 bg-violet-50/60 rounded-xl border border-violet-200 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="text-[10px] uppercase font-bold text-violet-900 tracking-wider block">
                        Official Presentation Allocation Status
                      </span>
                      <div className="text-sm font-bold text-slate-900 mt-0.5">
                        Not Allocated
                      </div>
                    </div>
                    <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 border border-amber-200 text-[10px] font-bold uppercase">
                      No Allocation ID Generated
                    </span>
                  </div>

                  {liveAllocationModalAbs.status === 'Rejected' ? (
                    <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-red-900 text-xs flex items-start gap-2">
                      <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      <span>
                        This abstract currently has status <strong>Rejected</strong>. Rejected
                        abstracts cannot be assigned an Official Presentation Allocation ID.
                      </span>
                    </div>
                  ) : (
                    <>
                      <p className="text-[11px] text-slate-600 leading-relaxed">
                        Selecting a category does <strong>not</strong> reserve an ID. An atomic
                        category-specific Presentation Allocation ID (
                        <span className="font-mono">AICONDD-OR-2027-xxx</span>,{' '}
                        <span className="font-mono">AICONDD-POST-2027-xxx</span>, or{' '}
                        <span className="font-mono">AICONDD-EPOST-2027-xxx</span>) is generated
                        only when you click <strong>Confirm Allocation</strong>.
                      </p>

                      <div>
                        <label className="text-[10px] uppercase font-bold text-purple-900 block mb-1">
                          Select Official Presentation Category
                        </label>
                        <select
                          aria-label="Select Official Presentation Category"
                          value={allocationCategoryChoice}
                          onChange={(e) => setAllocationCategoryChoice(e.target.value)}
                          className="w-full p-2.5 bg-white border border-purple-300 rounded-lg text-xs font-semibold text-slate-900 outline-none focus:border-purple-600"
                        >
                          <option value="">-- Select Official Presentation Category --</option>
                          {OFFICIAL_ALLOCATION_CATEGORIES.map((cat) => (
                            <option key={cat} value={cat}>
                              {cat}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <span className="text-[11px] font-mono text-slate-500">
                          {allocationCategoryChoice === 'Oral Presentation'
                            ? 'Target Sequence: AICONDD-OR-2027-xxx'
                            : allocationCategoryChoice === 'Poster Presentation'
                            ? 'Target Sequence: AICONDD-POST-2027-xxx'
                            : allocationCategoryChoice === 'E-Poster Presentation'
                            ? 'Target Sequence: AICONDD-EPOST-2027-xxx'
                            : 'Select a category to preview ID prefix'}
                        </span>
                        <button
                          type="button"
                          disabled={
                            !allocationCategoryChoice ||
                            allocationConfirming ||
                            allocationEmailSending
                          }
                          onClick={handleConfirmOfficialAllocation}
                          className="px-4 py-2 bg-purple-700 hover:bg-purple-800 text-white rounded-lg text-xs font-bold uppercase tracking-wider inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-xs"
                        >
                          {allocationConfirming || allocationEmailSending ? (
                            <>
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                              <span>
                                {allocationConfirming
                                  ? 'Confirming & Issuing ID...'
                                  : 'Sending Confirmation Email...'}
                              </span>
                            </>
                          ) : (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Confirm Allocation &amp; Generate ID</span>
                            </>
                          )}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Allocation History Log */}
              {Array.isArray(liveAllocationModalAbs.allocationHistory) &&
                liveAllocationModalAbs.allocationHistory.length > 0 && (
                  <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase text-slate-700">
                        Allocation History Log ({liveAllocationModalAbs.allocationHistory.length})
                      </span>
                    </div>
                    <div className="space-y-2">
                      {[...liveAllocationModalAbs.allocationHistory]
                        .reverse()
                        .map((entry, idx) => (
                          <div
                            key={`${entry.allocationId}-${idx}`}
                            className="p-2.5 bg-white rounded-lg border border-slate-200 text-[11px] space-y-1"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span className="font-mono font-bold text-indigo-900">
                                  {entry.allocationId}
                                </span>
                                <span className="font-semibold text-slate-700">
                                  {entry.category}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold uppercase ${
                                    entry.status === 'Active'
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : 'bg-slate-200 text-slate-700'
                                  }`}
                                >
                                  {entry.status}
                                </span>
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[9.5px] font-semibold ${
                                    entry.emailStatus === 'Sent'
                                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                      : (entry.emailStatus as string) === 'Already Sent'
                                      ? 'bg-sky-50 text-sky-700 border border-sky-200'
                                      : entry.emailStatus === 'Duplicate Suppressed'
                                      ? 'bg-orange-50 text-orange-700 border border-orange-200'
                                      : entry.emailStatus === 'Failed'
                                      ? 'bg-red-50 text-red-700 border border-red-200'
                                      : 'bg-amber-50 text-amber-700 border border-amber-200'
                                  }`}
                                >
                                  Mail: {entry.emailStatus || 'Pending'}
                                </span>
                              </div>
                            </div>
                            <div className="text-[10px] text-slate-500">
                              Allocated on{' '}
                              {entry.allocatedAt
                                ? new Date(entry.allocatedAt).toLocaleString('en-IN')
                                : '—'}{' '}
                              by {entry.allocatedBy || 'org.secy.cp@srmist.edu.in'}
                            </div>
                            {entry.status === 'Superseded' && (
                              <div className="text-[10px] text-amber-800 bg-amber-50/80 px-2 py-1 rounded border border-amber-200/80">
                                Superseded on{' '}
                                {entry.supersededAt
                                  ? new Date(entry.supersededAt).toLocaleString('en-IN')
                                  : '—'}
                                {entry.supersededReason ? ` · ${entry.supersededReason}` : ''}
                              </div>
                            )}
                          </div>
                        ))}
                    </div>
                  </div>
                )}

              <div className="pt-2 border-t border-slate-200 flex items-center justify-end">
                <button
                  type="button"
                  disabled={allocationConfirming || allocationEmailSending}
                  onClick={closeOfficialAllocationModal}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-lg text-xs cursor-pointer disabled:opacity-40"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
