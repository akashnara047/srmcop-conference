import {
  Auth,
  AuthCredential,
  EmailAuthProvider,
  User,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  updatePassword,
} from 'firebase/auth';
import { AUTHORIZED_ADMIN_EMAILS } from './backupService';

export const ORG_SECRETARY_USERNAME = 'org.secy.cp';
export const ORG_SECRETARY_EMAIL = 'org.secy.cp@srmist.edu.in';
export const MIN_ADMIN_PASSWORD_LENGTH = 8;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Resolves a username or email input to the canonical lowercase email address.
 * Preserves the existing `org.secy.cp` -> `org.secy.cp@srmist.edu.in` alias.
 */
export function resolveOrgSecretaryEmail(usernameOrEmail: string): string {
  const trimmed = usernameOrEmail.trim().toLowerCase();
  if (!trimmed) {
    return '';
  }
  if (trimmed === ORG_SECRETARY_USERNAME) {
    return ORG_SECRETARY_EMAIL;
  }
  if (!trimmed.includes('@')) {
    return `${trimmed}@srmist.edu.in`;
  }
  return trimmed;
}

/**
 * Resolves and validates the target email for a password-reset request.
 * Defaults to the registered Org. Secretary email (`org.secy.cp@srmist.edu.in`)
 * when left empty and restricts reset initiation to registered authorised accounts.
 */
export function resolvePasswordResetTargetEmail(
  usernameOrEmail?: string
): { ok: true; email: string } | { ok: false; error: string } {
  const raw = (usernameOrEmail || '').trim();
  const resolved = raw ? resolveOrgSecretaryEmail(raw) : ORG_SECRETARY_EMAIL;

  if (!EMAIL_PATTERN.test(resolved)) {
    return {
      ok: false,
      error: 'Please enter a valid username or registered email address.',
    };
  }

  const authorizedSet = new Set(AUTHORIZED_ADMIN_EMAILS.map((e) => e.trim().toLowerCase()));
  if (!authorizedSet.has(resolved)) {
    return {
      ok: false,
      error: 'Account not found. Please enter the registered Org. Secretary account email.',
    };
  }

  return { ok: true, email: resolved };
}

export interface PasswordChangeInput {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

/**
 * Validates current, new, and confirmation passwords prior to reauthentication.
 */
export function validatePasswordChangeInput(
  input: PasswordChangeInput
): { ok: true } | { ok: false; error: string } {
  if (!input.currentPassword) {
    return { ok: false, error: 'Please enter your current password.' };
  }
  if (!input.newPassword || input.newPassword.length < MIN_ADMIN_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `New password must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters long.`,
    };
  }
  if (input.newPassword !== input.confirmPassword) {
    return { ok: false, error: 'New password and confirmation do not match.' };
  }
  if (input.newPassword === input.currentPassword) {
    return {
      ok: false,
      error: 'New password must be different from your current password.',
    };
  }
  return { ok: true };
}

/**
 * Maps Firebase Auth error codes into clear, safe user-facing messages
 * without exposing raw tokens, credentials, or internal stack traces.
 */
export function mapFirebaseAuthError(
  error: unknown,
  context: 'login' | 'reset' | 'changePassword'
): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';

  switch (code) {
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      if (context === 'changePassword') {
        return 'Current password is incorrect. Please verify your current password and try again.';
      }
      return 'Invalid username/email or password. Please check your credentials and try again.';
    case 'auth/user-not-found':
      if (context === 'reset') {
        return 'Account not found. No registered password account exists for this email address.';
      }
      return 'Org. Secretary account not found. Please check your username or email.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/weak-password':
      return `The new password is too weak. Please choose a stronger password with at least ${MIN_ADMIN_PASSWORD_LENGTH} characters.`;
    case 'auth/requires-recent-login':
      return 'For security, please sign out and sign in again before changing your password.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a few minutes before trying again.';
    case 'auth/network-request-failed':
      return 'Network error while contacting the authentication service. Please check your connection and try again.';
    case 'auth/user-disabled':
      return 'This account has been disabled. Please contact the conference administrator.';
    case 'auth/operation-not-allowed':
      return 'Email/password authentication is currently disabled in the authentication provider.';
    default:
      if (context === 'reset') {
        return 'Unable to send password reset email. Please try again later.';
      }
      if (context === 'changePassword') {
        return 'Unable to update password. Please verify your current password and try again.';
      }
      return 'Authentication failed. Please verify your credentials and try again.';
  }
}

export interface PasswordResetDependencies {
  sendResetFn?: (authInstance: Auth, email: string) => Promise<void>;
}

/**
 * Sends a secure, time-limited Firebase Auth password reset email to the
 * registered Org. Secretary account (defaults to org.secy.cp@srmist.edu.in).
 */
export async function requestOrgSecretaryPasswordReset(
  authInstance: Auth,
  usernameOrEmail?: string,
  deps: PasswordResetDependencies = {}
): Promise<{ ok: true; email: string } | { ok: false; error: string }> {
  const resolved = resolvePasswordResetTargetEmail(usernameOrEmail);
  if (!resolved.ok) {
    return resolved;
  }

  const sendFn = deps.sendResetFn || sendPasswordResetEmail;
  try {
    await sendFn(authInstance, resolved.email);
    return { ok: true, email: resolved.email };
  } catch (err) {
    return {
      ok: false,
      error: mapFirebaseAuthError(err, 'reset'),
    };
  }
}

export interface ChangePasswordDependencies {
  buildCredentialFn?: (email: string, password: string) => AuthCredential;
  reauthenticateFn?: (user: User, credential: AuthCredential) => Promise<unknown>;
  updatePasswordFn?: (user: User, newPassword: string) => Promise<void>;
}

/**
 * Securely updates the currently authenticated Org. Secretary account's password
 * by reauthenticating with the current password first and mutating the existing
 * Firebase Auth user in place (no duplicate account creation).
 */
export async function changeAuthenticatedAdminPassword(
  currentUser: User | null,
  input: PasswordChangeInput,
  deps: ChangePasswordDependencies = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  const validation = validatePasswordChangeInput(input);
  if (!validation.ok) {
    return validation;
  }

  if (!currentUser || !currentUser.email) {
    return {
      ok: false,
      error: 'No authenticated Org. Secretary session found. Please sign in again.',
    };
  }

  const buildCredential = deps.buildCredentialFn || EmailAuthProvider.credential;
  const reauth = deps.reauthenticateFn || reauthenticateWithCredential;
  const updatePwd = deps.updatePasswordFn || updatePassword;

  try {
    const credential = buildCredential(currentUser.email, input.currentPassword);
    await reauth(currentUser, credential);
    await updatePwd(currentUser, input.newPassword);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: mapFirebaseAuthError(err, 'changePassword'),
    };
  }
}
