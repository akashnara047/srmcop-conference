import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Auth, AuthCredential, User } from 'firebase/auth';
import {
  ORG_SECRETARY_EMAIL,
  ORG_SECRETARY_USERNAME,
  changeAuthenticatedAdminPassword,
  mapFirebaseAuthError,
  requestOrgSecretaryPasswordReset,
  resolveOrgSecretaryEmail,
  resolvePasswordResetTargetEmail,
  validatePasswordChangeInput,
} from '../src/lib/adminAuthService';

test('resolveOrgSecretaryEmail preserves existing org.secy.cp username alias and email login', () => {
  assert.equal(resolveOrgSecretaryEmail(ORG_SECRETARY_USERNAME), ORG_SECRETARY_EMAIL);
  assert.equal(resolveOrgSecretaryEmail('  ORG.SECY.CP  '), ORG_SECRETARY_EMAIL);
  assert.equal(resolveOrgSecretaryEmail('org.secy.cp@srmist.edu.in'), ORG_SECRETARY_EMAIL);
  assert.equal(resolveOrgSecretaryEmail(''), '');
});

test('requestOrgSecretaryPasswordReset sends secure reset email to org.secy.cp@srmist.edu.in', async () => {
  const sentTo: string[] = [];
  const fakeAuth = {} as Auth;

  const defaultResult = await requestOrgSecretaryPasswordReset(fakeAuth, '', {
    sendResetFn: async (_auth, email) => {
      sentTo.push(email);
    },
  });
  assert.deepEqual(defaultResult, { ok: true, email: ORG_SECRETARY_EMAIL });

  const usernameResult = await requestOrgSecretaryPasswordReset(fakeAuth, 'org.secy.cp', {
    sendResetFn: async (_auth, email) => {
      sentTo.push(email);
    },
  });
  assert.deepEqual(usernameResult, { ok: true, email: ORG_SECRETARY_EMAIL });
  assert.deepEqual(sentTo, [ORG_SECRETARY_EMAIL, ORG_SECRETARY_EMAIL]);
});

test('requestOrgSecretaryPasswordReset rejects unregistered accounts and handles provider errors', async () => {
  let called = false;
  const fakeAuth = {} as Auth;

  const unknownResult = await requestOrgSecretaryPasswordReset(
    fakeAuth,
    'unregistered@example.com',
    {
      sendResetFn: async () => {
        called = true;
      },
    }
  );
  assert.equal(unknownResult.ok, false);
  assert.equal(called, false);
  assert.match(unknownResult.error, /account not found/i);

  const notFoundProvider = await requestOrgSecretaryPasswordReset(fakeAuth, ORG_SECRETARY_EMAIL, {
    sendResetFn: async () => {
      throw { code: 'auth/user-not-found' };
    },
  });
  assert.equal(notFoundProvider.ok, false);
  assert.match(notFoundProvider.error, /account not found/i);

  const networkFail = await requestOrgSecretaryPasswordReset(fakeAuth, ORG_SECRETARY_EMAIL, {
    sendResetFn: async () => {
      throw { code: 'auth/network-request-failed' };
    },
  });
  assert.equal(networkFail.ok, false);
  assert.match(networkFail.error, /network error/i);
});

test('resolvePasswordResetTargetEmail validates format and authorisation', () => {
  assert.deepEqual(resolvePasswordResetTargetEmail('org.secy.cp@srmist.edu.in'), {
    ok: true,
    email: ORG_SECRETARY_EMAIL,
  });
  const invalid = resolvePasswordResetTargetEmail('invalid email@bad');
  assert.equal(invalid.ok, false);
});

test('validatePasswordChangeInput enforces current password, length, match, and distinctness', () => {
  assert.equal(
    validatePasswordChangeInput({
      currentPassword: '',
      newPassword: 'NewStrongPassword!1',
      confirmPassword: 'NewStrongPassword!1',
    }).ok,
    false
  );
  assert.equal(
    validatePasswordChangeInput({
      currentPassword: 'oldPassword',
      newPassword: 'short',
      confirmPassword: 'short',
    }).ok,
    false
  );
  assert.equal(
    validatePasswordChangeInput({
      currentPassword: 'oldPassword',
      newPassword: 'NewStrongPassword!1',
      confirmPassword: 'DifferentPassword!2',
    }).ok,
    false
  );
  assert.equal(
    validatePasswordChangeInput({
      currentPassword: 'SamePassword123!',
      newPassword: 'SamePassword123!',
      confirmPassword: 'SamePassword123!',
    }).ok,
    false
  );
  assert.deepEqual(
    validatePasswordChangeInput({
      currentPassword: 'OldPassword123!',
      newPassword: 'NewStrongPassword!1',
      confirmPassword: 'NewStrongPassword!1',
    }),
    { ok: true }
  );
});

test('changeAuthenticatedAdminPassword reauthenticates, updates existing account in place, and invalidates old password', async () => {
  // Simulated single Firebase Auth user record (proves same UID is mutated in place)
  const storedAccount = {
    uid: 'org-secy-existing-uid',
    email: ORG_SECRETARY_EMAIL,
    password: 'initial-existing-password',
  };
  const fakeUser = {
    uid: storedAccount.uid,
    email: storedAccount.email,
  } as unknown as User;

  const events: string[] = [];

  const buildCredentialFn = (email: string, password: string) =>
    ({ email, password, providerId: 'password', signInMethod: 'password' }) as unknown as AuthCredential;

  const reauthenticateFn = async (user: User, cred: AuthCredential) => {
    const c = cred as unknown as { email: string; password: string };
    events.push(`reauth:${user.uid}`);
    if (c.email !== storedAccount.email || c.password !== storedAccount.password) {
      throw { code: 'auth/wrong-password' };
    }
    return { user };
  };

  const updatePasswordFn = async (user: User, nextPassword: string) => {
    events.push(`update:${user.uid}`);
    storedAccount.password = nextPassword;
  };

  // 1. Wrong current password must fail without mutating stored password
  const badCurrent = await changeAuthenticatedAdminPassword(
    fakeUser,
    {
      currentPassword: 'wrong-current-password',
      newPassword: 'UpdatedSecurePassword#2027',
      confirmPassword: 'UpdatedSecurePassword#2027',
    },
    { buildCredentialFn, reauthenticateFn, updatePasswordFn }
  );
  assert.equal(badCurrent.ok, false);
  assert.match(badCurrent.error, /current password is incorrect/i);
  assert.equal(storedAccount.password, 'initial-existing-password');

  // 2. Valid current password reauthenticates and updates password on the same existing UID
  events.length = 0;
  const success = await changeAuthenticatedAdminPassword(
    fakeUser,
    {
      currentPassword: 'initial-existing-password',
      newPassword: 'UpdatedSecurePassword#2027',
      confirmPassword: 'UpdatedSecurePassword#2027',
    },
    { buildCredentialFn, reauthenticateFn, updatePasswordFn }
  );
  assert.deepEqual(success, { ok: true });
  assert.deepEqual(events, [`reauth:${storedAccount.uid}`, `update:${storedAccount.uid}`]);
  assert.equal(storedAccount.password, 'UpdatedSecurePassword#2027');

  // 3. Old password no longer reauthenticates / logs in; new password works
  const oldAfterChange = await changeAuthenticatedAdminPassword(
    fakeUser,
    {
      currentPassword: 'initial-existing-password',
      newPassword: 'AnotherSecurePassword#2028',
      confirmPassword: 'AnotherSecurePassword#2028',
    },
    { buildCredentialFn, reauthenticateFn, updatePasswordFn }
  );
  assert.equal(oldAfterChange.ok, false);

  const newAfterChange = await changeAuthenticatedAdminPassword(
    fakeUser,
    {
      currentPassword: 'UpdatedSecurePassword#2027',
      newPassword: 'AnotherSecurePassword#2028',
      confirmPassword: 'AnotherSecurePassword#2028',
    },
    { buildCredentialFn, reauthenticateFn, updatePasswordFn }
  );
  assert.deepEqual(newAfterChange, { ok: true });
  assert.equal(storedAccount.password, 'AnotherSecurePassword#2028');
});

test('mapFirebaseAuthError produces safe, user-friendly messages across contexts', () => {
  assert.match(
    mapFirebaseAuthError({ code: 'auth/invalid-credential' }, 'login'),
    /invalid username\/email or password/i
  );
  assert.match(
    mapFirebaseAuthError({ code: 'auth/invalid-credential' }, 'changePassword'),
    /current password is incorrect/i
  );
  assert.match(
    mapFirebaseAuthError({ code: 'auth/too-many-requests' }, 'reset'),
    /too many attempts/i
  );
});

test('AdminPortal.tsx production login screen removes default credentials, Google sign-in, and client account creation', () => {
  const source = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/AdminPortal.tsx'),
    'utf8'
  );

  // 1. Default credential hints and hardcoded password completely removed
  assert.equal(source.includes('password123'), false, 'Default password must not appear in AdminPortal.tsx');
  assert.equal(
    source.includes('Default: <span className="font-mono text-cyan-300">org.secy.cp</span>'),
    false,
    'Default username hint must be removed'
  );

  // 2. Google Sign-in completely removed
  assert.equal(source.includes('Sign in with Google Account'), false, 'Google Sign-in button must be removed');
  assert.equal(source.includes('GoogleAuthProvider'), false, 'GoogleAuthProvider import must be removed');
  assert.equal(source.includes('signInWithPopup'), false, 'signInWithPopup import must be removed');
  assert.equal(source.includes('handleGoogleLogin'), false, 'handleGoogleLogin handler must be removed');

  // 3. No client-side duplicate account creation
  assert.equal(
    source.includes('createUserWithEmailAndPassword'),
    false,
    'Login flow must not create new accounts'
  );

  // 4. Forgot Password & Current Password reauthentication UI present
  assert.equal(source.includes('Forgot Password?'), true, 'Forgot Password? link must be present');
  assert.equal(source.includes('Current Password'), true, 'Current Password field must be present in dashboard');
  assert.equal(
    source.includes('requestOrgSecretaryPasswordReset'),
    true,
    'Forgot Password must use requestOrgSecretaryPasswordReset'
  );
  assert.equal(
    source.includes('changeAuthenticatedAdminPassword'),
    true,
    'Dashboard Change Password must use changeAuthenticatedAdminPassword'
  );
});
