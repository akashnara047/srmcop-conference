/**
 * SRMCOP Conference Email Service (SRMCON 2027)
 * Google Apps Script Web App Code (Phase 2: Instance-Scoped Idempotency & Audit Hardening)
 *
 * Required Script Property (Project Settings -> Script Properties):
 *   VERCEL_EMAIL_SECRET = <must match Vercel GOOGLE_APPS_SCRIPT_SECRET>
 *
 * Optional Script Property:
 *   EMAIL_CC_ADDRESS    = <defaults to org.secy.cp@srmist.edu.in>
 *
 * Supported Actions:
 *   1. health
 *   2. registration_received       (Event 1 - Registration Done / Pending Payment Verification; NO PDF)
 *   3. registration_confirmation   (Event 2 - Registration Confirmed after Payment Verification + PDF)
 *   4. abstract_confirmation       (Event 3 - Abstract Submission Acknowledgement + PDF)
 *   5. abstract_acceptance         (Event 4 - Abstract Accepted + PDF)
 *   6. presentation_allocation     (Event 5 - Official Presentation Allocation Confirmation + PDF)
 *   7. cleanup_trial_sent_events   (Authenticated maintenance action: dry-run preview & selective trial cleanup)
 */

var SERVICE_NAME = 'SRMCOP Conference Email Service';
var SCRIPT_VERSION = '2027.6-instance-idempotency';
var DEFAULT_CC_EMAIL = 'org.secy.cp@srmist.edu.in';
var EVENT_LOCK_PREFIX = 'SENT_EVENT_';
var CACHE_TTL_SECONDS = 21600; // 6 hours fast duplicate cache

var VALID_EVENT_ID_REGEX = /^[a-zA-Z0-9_\-]{3,128}$/;
var VALID_INSTANCE_ID_REGEX = /^[A-Z0-9][A-Z0-9_-]{7,63}$/;
var EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

var RESERVED_SCRIPT_PROPERTIES = {
  VERCEL_EMAIL_SECRET: true,
  EMAIL_CC_ADDRESS: true,
};

var EMAIL_ACTIONS = {
  registration_received: true,
  registration_confirmation: true,
  abstract_confirmation: true,
  abstract_acceptance: true,
  presentation_allocation: true,
};

var ATTACHMENT_REQUIRED_ACTIONS = {
  registration_confirmation: true,
  abstract_confirmation: true,
  abstract_acceptance: true,
  presentation_allocation: true,
};

function doPost(e) {
  var expectedSecret = '';
  var parsedEventId = '';
  var parsedAction = '';

  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({
        success: false,
        status: 'FAILED',
        error: 'Missing JSON request body.',
      });
    }

    var payload;
    try {
      payload = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return jsonResponse({
        success: false,
        status: 'FAILED',
        error: 'Invalid JSON request body.',
      });
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return jsonResponse({
        success: false,
        status: 'FAILED',
        error: 'Request payload must be a JSON object.',
      });
    }

    var props = PropertiesService.getScriptProperties();
    expectedSecret = String(props.getProperty('VERCEL_EMAIL_SECRET') || '').trim();

    if (!expectedSecret) {
      return jsonResponse({
        success: false,
        status: 'FAILED',
        authenticated: false,
        error: 'Server secret not configured.',
      });
    }

    var providedToken = typeof payload.token === 'string' ? payload.token : '';
    if (!providedToken || !constantTimeEqual(providedToken, expectedSecret)) {
      return jsonResponse({
        success: false,
        status: 'FAILED',
        authenticated: false,
        error: 'Unauthorized: invalid token.',
      });
    }

    parsedAction = String(payload.action || '').trim();

    if (parsedAction === 'health') {
      var activeCc = String(props.getProperty('EMAIL_CC_ADDRESS') || DEFAULT_CC_EMAIL).trim();
      return jsonResponse({
        success: true,
        service: SERVICE_NAME,
        version: SCRIPT_VERSION,
        attachmentSupported: true,
        presentationAllocationSupported: true,
        supportedActions: [
          'health',
          'registration_received',
          'registration_confirmation',
          'abstract_confirmation',
          'abstract_acceptance',
          'presentation_allocation',
        ],
        defaultCcEmail: activeCc,
        remainingQuota: MailApp.getRemainingDailyQuota(),
      });
    }

    if (parsedAction === 'cleanup_trial_sent_events') {
      return handleTrialCleanup(payload, props);
    }

    if (!EMAIL_ACTIONS[parsedAction]) {
      return jsonResponse({
        success: false,
        status: 'FAILED',
        error: 'Unsupported action: ' + parsedAction,
      });
    }

    parsedEventId = String(payload.eventId || '').trim();
    var recipient = String(payload.to || payload.recipient || payload.email || '').trim();
    var subject = String(payload.subject || '').trim();
    var htmlBody = String(payload.htmlBody || payload.html || '').trim();
    var textBody = String(payload.textBody || payload.body || '').trim();

    if (!parsedEventId) {
      return jsonResponse({
        success: false,
        status: 'FAILED',
        action: parsedAction,
        error: 'Missing required eventId.',
      });
    }

    if (!VALID_EVENT_ID_REGEX.test(parsedEventId)) {
      return jsonResponse({
        success: false,
        status: 'FAILED',
        eventId: parsedEventId,
        action: parsedAction,
        error: 'Invalid eventId format.',
      });
    }

    var identityCheck = validateEventIdentityContract(parsedAction, parsedEventId, payload);
    if (!identityCheck.valid) {
      logAuditEvent({
        eventId: parsedEventId,
        instanceType: identityCheck.instanceType,
        sourceInstanceId: identityCheck.sourceInstanceId,
        action: parsedAction,
        recipientCount: recipient ? 1 : 0,
        ccIncluded: false,
        attachmentIncluded: false,
        outcome: 'FAILED',
        reason: identityCheck.error,
      });
      return jsonResponse({
        success: false,
        status: 'FAILED',
        eventId: parsedEventId,
        action: parsedAction,
        error: identityCheck.error,
      });
    }

    if (!recipient || !isValidSingleEmail(recipient)) {
      return jsonResponse({
        success: false,
        status: 'FAILED',
        eventId: parsedEventId,
        action: parsedAction,
        error: 'Missing or invalid recipient email address.',
      });
    }

    if (!subject || hasHeaderInjectionChars(subject)) {
      return jsonResponse({
        success: false,
        status: 'FAILED',
        eventId: parsedEventId,
        action: parsedAction,
        error: 'Missing or invalid email subject.',
      });
    }

    var requiresAttachment = Boolean(ATTACHMENT_REQUIRED_ACTIONS[parsedAction]);

    // Parse & validate attachments before acquiring send lock or sending
    var attachmentPrep = prepareAttachments(parsedAction, parsedEventId, payload, requiresAttachment);
    if (!attachmentPrep.ok) {
      logAuditEvent({
        eventId: parsedEventId,
        instanceType: identityCheck.instanceType,
        sourceInstanceId: identityCheck.sourceInstanceId,
        action: parsedAction,
        recipientCount: 1,
        ccIncluded: false,
        attachmentIncluded: false,
        outcome: 'FAILED',
        reason: attachmentPrep.error,
      });
      return jsonResponse({
        success: false,
        status: 'FAILED',
        service: SERVICE_NAME,
        version: SCRIPT_VERSION,
        eventId: parsedEventId,
        action: parsedAction,
        attachmentReceived: attachmentPrep.attachmentReceived,
        blobCreated: false,
        attachmentCount: 0,
        error: attachmentPrep.error,
      });
    }

    // Acquire script lock for atomic idempotency check + MailApp send + property persistence
    var lock = LockService.getScriptLock();
    var lockAcquired = false;
    try {
      lock.waitLock(8000);
      lockAcquired = true;
    } catch (lockErr) {
      logAuditEvent({
        eventId: parsedEventId,
        instanceType: identityCheck.instanceType,
        sourceInstanceId: identityCheck.sourceInstanceId,
        action: parsedAction,
        recipientCount: 1,
        ccIncluded: false,
        attachmentIncluded: attachmentPrep.blobs.length > 0,
        outcome: 'FAILED',
        reason: 'Lock acquisition timeout',
      });
      return jsonResponse({
        success: false,
        status: 'FAILED',
        service: SERVICE_NAME,
        version: SCRIPT_VERSION,
        eventId: parsedEventId,
        action: parsedAction,
        error: 'Could not acquire email dispatch lock. Please retry.',
      });
    }

    try {
      var cache = CacheService.getScriptCache();
      var eventKey = EVENT_LOCK_PREFIX + parsedEventId;

      var persistedSentAt = String(props.getProperty(eventKey) || '').trim();
      var cachedSentAt = String(cache.get(eventKey) || '').trim();

      if (persistedSentAt || cachedSentAt) {
        var originalSentAt = persistedSentAt || cachedSentAt || null;
        logAuditEvent({
          eventId: parsedEventId,
          instanceType: identityCheck.instanceType,
          sourceInstanceId: identityCheck.sourceInstanceId,
          action: parsedAction,
          recipientCount: 1,
          ccIncluded: false,
          attachmentIncluded: attachmentPrep.blobs.length > 0,
          outcome: 'DUPLICATE_SUPPRESSED',
          sentAt: originalSentAt,
        });

        return jsonResponse({
          success: true,
          status: 'DUPLICATE_SUPPRESSED',
          newlySent: false,
          service: SERVICE_NAME,
          version: SCRIPT_VERSION,
          eventId: parsedEventId,
          sourceInstanceId: identityCheck.sourceInstanceId || null,
          instanceType: identityCheck.instanceType || null,
          action: parsedAction,
          recipient: recipient,
          duplicate: true,
          alreadySent: true,
          duplicatePrevented: true,
          sentAt: originalSentAt,
          mailAppSent: false,
        });
      }

      var ccRecipient = resolveCcHeader(recipient, payload.cc, props);

      var mailOptions = {
        name: 'SRMCON 2027 Secretariat',
      };

      if (ccRecipient) {
        mailOptions.cc = ccRecipient;
      }

      if (htmlBody) {
        mailOptions.htmlBody = htmlBody;
      }

      if (attachmentPrep.blobs.length > 0) {
        mailOptions.attachments = attachmentPrep.blobs;
      }

      try {
        MailApp.sendEmail(
          recipient,
          subject,
          textBody || 'Please view this message in an HTML-capable email client.',
          mailOptions
        );
      } catch (sendErr) {
        var safeSendErr = sanitizeErrorMessage(sendErr, expectedSecret, 'MailApp dispatch failed.');
        logAuditEvent({
          eventId: parsedEventId,
          instanceType: identityCheck.instanceType,
          sourceInstanceId: identityCheck.sourceInstanceId,
          action: parsedAction,
          recipientCount: 1,
          ccIncluded: Boolean(ccRecipient),
          attachmentIncluded: attachmentPrep.blobs.length > 0,
          outcome: 'FAILED',
          reason: safeSendErr,
        });

        return jsonResponse({
          success: false,
          status: 'FAILED',
          service: SERVICE_NAME,
          version: SCRIPT_VERSION,
          eventId: parsedEventId,
          sourceInstanceId: identityCheck.sourceInstanceId || null,
          instanceType: identityCheck.instanceType || null,
          action: parsedAction,
          error: safeSendErr,
        });
      }

      // Only persist idempotency markers AFTER MailApp.sendEmail succeeds
      var sentAt = new Date().toISOString();
      props.setProperty(eventKey, sentAt);
      cache.put(eventKey, sentAt, CACHE_TTL_SECONDS);

      logAuditEvent({
        eventId: parsedEventId,
        instanceType: identityCheck.instanceType,
        sourceInstanceId: identityCheck.sourceInstanceId,
        action: parsedAction,
        recipientCount: 1,
        ccIncluded: Boolean(ccRecipient),
        attachmentIncluded: attachmentPrep.blobs.length > 0,
        attachmentCount: attachmentPrep.blobs.length,
        attachmentBytes: attachmentPrep.totalBytes,
        outcome: 'SENT',
        sentAt: sentAt,
      });

      return jsonResponse({
        success: true,
        status: 'SENT',
        service: SERVICE_NAME,
        version: SCRIPT_VERSION,
        eventId: parsedEventId,
        sourceInstanceId: identityCheck.sourceInstanceId || null,
        instanceType: identityCheck.instanceType || null,
        action: parsedAction,
        recipient: recipient,
        cc: ccRecipient || null,
        sentAt: sentAt,
        newlySent: true,
        duplicate: false,
        alreadySent: false,
        duplicatePrevented: false,
        attachmentReceived: attachmentPrep.attachmentReceived,
        blobCreated: attachmentPrep.blobs.length > 0,
        attachmentCount: attachmentPrep.blobs.length,
        attachmentFilenames: attachmentPrep.filenames,
        attachmentBytes: attachmentPrep.totalBytes,
        mailAppSent: true,
        remainingQuota: MailApp.getRemainingDailyQuota(),
      });
    } finally {
      if (lockAcquired) {
        try {
          lock.releaseLock();
        } catch (ignoreRelease) {}
      }
    }
  } catch (err) {
    var safeMessage = sanitizeErrorMessage(err, expectedSecret, 'Unexpected Apps Script error.');
    Logger.log('[SRMCON][AUDIT] outcome=FAILED action=' + (parsedAction || 'unknown') + ' error=' + safeMessage);
    var errorBody = {
      success: false,
      status: 'FAILED',
      error: safeMessage,
    };
    if (parsedEventId) {
      errorBody.eventId = parsedEventId;
    }
    if (parsedAction) {
      errorBody.action = parsedAction;
    }
    return jsonResponse(errorBody);
  }
}

function validateEventIdentityContract(action, eventId, payload) {
  var upperEventId = String(eventId || '').toUpperCase();
  var rawSourceInstance = String(
    payload.sourceInstanceId ||
      payload.allocationInstanceId ||
      (payload.data && (payload.data.sourceInstanceId || payload.data.allocationInstanceId)) ||
      ''
  )
    .trim()
    .toUpperCase();
  var rawInstanceType = String(payload.instanceType || '').trim().toLowerCase();

  var allowedInstanceTypes = {
    registration: true,
    abstract: true,
    allocation: true,
  };

  if (rawInstanceType && !allowedInstanceTypes[rawInstanceType]) {
    return {
      valid: false,
      error: 'Invalid instanceType: ' + rawInstanceType + '.',
    };
  }

  if (rawSourceInstance && !VALID_INSTANCE_ID_REGEX.test(rawSourceInstance)) {
    return {
      valid: false,
      error: 'Invalid sourceInstanceId format.',
    };
  }

  var isTestEvent = upperEventId.indexOf('EMAIL_TEST_') === 0;
  var sepIdx = upperEventId.indexOf('__');
  var embeddedInstanceId = '';
  var inferredType = '';

  if (sepIdx >= 0) {
    var rest = upperEventId.slice(sepIdx + 2);
    if (!rest) {
      return {
        valid: false,
        error: 'Malformed instance-scoped eventId: missing instance token.',
      };
    }

    if (upperEventId.indexOf('EMAIL_PRES_ALLOC_') === 0) {
      var allocMatch = rest.match(/^(.+)_(?:1|R[1-9]\d*)$/);
      if (!allocMatch || !allocMatch[1]) {
        return {
          valid: false,
          error: 'Malformed allocation eventId: missing attempt suffix.',
        };
      }
      embeddedInstanceId = allocMatch[1];
      inferredType = 'allocation';
    } else if (
      upperEventId.indexOf('EMAIL_REG_RECEIVED_') === 0 ||
      upperEventId.indexOf('EMAIL_REG_CONFIRMED_') === 0
    ) {
      embeddedInstanceId = rest;
      inferredType = 'registration';
    } else if (
      upperEventId.indexOf('EMAIL_ABS_SUBMITTED_') === 0 ||
      upperEventId.indexOf('EMAIL_ABS_ACCEPTED_') === 0
    ) {
      embeddedInstanceId = rest;
      inferredType = 'abstract';
    } else if (!isTestEvent) {
      return {
        valid: false,
        error: 'Unrecognized instance-scoped eventId prefix.',
      };
    }

    if (embeddedInstanceId && !VALID_INSTANCE_ID_REGEX.test(embeddedInstanceId)) {
      return {
        valid: false,
        error: 'Malformed embedded instance token in eventId.',
      };
    }

    if (inferredType === 'registration') {
      if (action !== 'registration_received' && action !== 'registration_confirmation') {
        return {
          valid: false,
          error: 'Action ' + action + ' does not match registration eventId.',
        };
      }
      if (embeddedInstanceId.indexOf('REGI_') !== 0) {
        return {
          valid: false,
          error: 'Registration eventId must embed a REGI_ instance token.',
        };
      }
      if (upperEventId.indexOf('EMAIL_REG_RECEIVED_') === 0 && action !== 'registration_received') {
        return { valid: false, error: 'Action mismatch for EMAIL_REG_RECEIVED_ eventId.' };
      }
      if (upperEventId.indexOf('EMAIL_REG_CONFIRMED_') === 0 && action !== 'registration_confirmation') {
        return { valid: false, error: 'Action mismatch for EMAIL_REG_CONFIRMED_ eventId.' };
      }
    } else if (inferredType === 'abstract') {
      if (action !== 'abstract_confirmation' && action !== 'abstract_acceptance') {
        return {
          valid: false,
          error: 'Action ' + action + ' does not match abstract eventId.',
        };
      }
      if (embeddedInstanceId.indexOf('ABSI_') !== 0) {
        return {
          valid: false,
          error: 'Abstract eventId must embed an ABSI_ instance token.',
        };
      }
      if (upperEventId.indexOf('EMAIL_ABS_SUBMITTED_') === 0 && action !== 'abstract_confirmation') {
        return { valid: false, error: 'Action mismatch for EMAIL_ABS_SUBMITTED_ eventId.' };
      }
      if (upperEventId.indexOf('EMAIL_ABS_ACCEPTED_') === 0 && action !== 'abstract_acceptance') {
        return { valid: false, error: 'Action mismatch for EMAIL_ABS_ACCEPTED_ eventId.' };
      }
    } else if (inferredType === 'allocation') {
      // Allow fallback transport action `abstract_acceptance` used by older allocation dispatchers
      if (action !== 'presentation_allocation' && action !== 'abstract_acceptance') {
        return {
          valid: false,
          error: 'Action ' + action + ' does not match presentation allocation eventId.',
        };
      }
      if (embeddedInstanceId.indexOf('ALCI_') !== 0) {
        return {
          valid: false,
          error: 'Allocation eventId must embed an ALCI_ instance token.',
        };
      }
    }

    if (rawSourceInstance && embeddedInstanceId && rawSourceInstance !== embeddedInstanceId) {
      return {
        valid: false,
        error: 'sourceInstanceId does not match eventId embedded instance identity.',
      };
    }

    if (rawInstanceType && inferredType && rawInstanceType !== inferredType) {
      return {
        valid: false,
        error: 'instanceType does not match eventId identity scope.',
      };
    }
  } else {
    // Legacy or EMAIL_TEST_* eventId: validate action/instanceType consistency if metadata is provided
    if (!inferredType && !isTestEvent) {
      if (action === 'registration_received' || action === 'registration_confirmation') {
        inferredType = 'registration';
      } else if (action === 'abstract_confirmation') {
        inferredType = 'abstract';
      } else if (action === 'presentation_allocation') {
        inferredType = 'allocation';
      } else if (action === 'abstract_acceptance') {
        inferredType = upperEventId.indexOf('EMAIL_PRES_ALLOC_') === 0 ? 'allocation' : 'abstract';
      }
    }

    if (rawInstanceType && inferredType && rawInstanceType !== inferredType) {
      return {
        valid: false,
        error: 'instanceType does not match email action.',
      };
    }

    if (rawSourceInstance && inferredType) {
      var expectedPrefix =
        inferredType === 'registration' ? 'REGI_' : inferredType === 'abstract' ? 'ABSI_' : 'ALCI_';
      if (rawSourceInstance.indexOf(expectedPrefix) !== 0) {
        return {
          valid: false,
          error: 'sourceInstanceId prefix does not match instanceType.',
        };
      }
    }
  }

  return {
    valid: true,
    sourceInstanceId: embeddedInstanceId || rawSourceInstance || '',
    instanceType: inferredType || rawInstanceType || (isTestEvent ? 'test' : ''),
  };
}

function resolveCcHeader(recipient, payloadCc, props) {
  var recipientLower = String(recipient || '').trim().toLowerCase();
  var configuredScriptCc = String(props.getProperty('EMAIL_CC_ADDRESS') || '').trim();
  var explicitCcRaw = typeof payloadCc === 'string' ? payloadCc.trim() : '';

  var explicitValidList = parseValidEmailList(explicitCcRaw);
  var configuredValidList = parseValidEmailList(configuredScriptCc);

  var combined = [];
  var seen = {};

  for (var i = 0; i < explicitValidList.length; i++) {
    var expEmail = explicitValidList[i];
    var expKey = expEmail.toLowerCase();
    if (expKey !== recipientLower && !seen[expKey]) {
      seen[expKey] = true;
      combined.push(expEmail);
    }
  }

  for (var j = 0; j < configuredValidList.length; j++) {
    var cfgEmail = configuredValidList[j];
    var cfgKey = cfgEmail.toLowerCase();
    if (cfgKey !== recipientLower && !seen[cfgKey]) {
      seen[cfgKey] = true;
      combined.push(cfgEmail);
    }
  }

  // Only fall back to DEFAULT_CC_EMAIL if neither EMAIL_CC_ADDRESS nor a valid explicit CC was provided
  if (explicitValidList.length === 0 && configuredValidList.length === 0) {
    var defKey = DEFAULT_CC_EMAIL.toLowerCase();
    if (defKey !== recipientLower && !seen[defKey]) {
      seen[defKey] = true;
      combined.push(DEFAULT_CC_EMAIL);
    }
  }

  return combined.join(', ');
}

function parseValidEmailList(raw) {
  if (!raw) return [];
  var parts = String(raw).split(',');
  var valid = [];
  for (var i = 0; i < parts.length; i++) {
    var email = String(parts[i] || '').trim();
    if (email && isValidSingleEmail(email)) {
      valid.push(email);
    }
  }
  return valid;
}

function prepareAttachments(action, eventId, payload, requiresAttachment) {
  var rawAttachments = [];
  if (payload.attachment && typeof payload.attachment === 'object') {
    rawAttachments = [payload.attachment];
  } else if (Array.isArray(payload.attachments) && payload.attachments.length > 0) {
    rawAttachments = payload.attachments;
  }

  if (action === 'registration_received') {
    // Event 1 must never include a PDF attachment
    return {
      ok: true,
      attachmentReceived: false,
      blobs: [],
      filenames: [],
      totalBytes: 0,
    };
  }

  var attachmentReceived = rawAttachments.length > 0;
  var blobs = [];
  var filenames = [];
  var totalBytes = 0;

  for (var i = 0; i < rawAttachments.length; i++) {
    var att = rawAttachments[i];
    if (!att || typeof att !== 'object') {
      continue;
    }

    var b64 = String(att.base64 || att.content || att.data || '')
      .replace(/^data:[^,]+,/, '')
      .replace(/\s+/g, '')
      .trim();

    var mimeType = String(att.mimeType || att.contentType || 'application/pdf').trim();
    var filename = sanitizeFilename(String(att.filename || att.name || 'SRMCON_2027_Document.pdf').trim());

    if (!b64) {
      return {
        ok: false,
        attachmentReceived: attachmentReceived,
        error: 'Attachment base64 payload was empty for ' + filename + '.',
      };
    }

    var bytes;
    try {
      bytes = Utilities.base64Decode(b64);
    } catch (decodeErr) {
      return {
        ok: false,
        attachmentReceived: attachmentReceived,
        error: 'Attachment base64 payload could not be decoded for ' + filename + '.',
      };
    }

    var decodedByteLen = bytes ? bytes.length : 0;
    if (!bytes || decodedByteLen < 5) {
      return {
        ok: false,
        attachmentReceived: attachmentReceived,
        error: 'Decoded PDF attachment bytes were empty or invalid.',
      };
    }

    // Verify PDF magic header "%PDF-" (37, 80, 68, 70, 45)
    var isPdfHeader =
      (bytes[0] & 0xff) === 37 &&
      (bytes[1] & 0xff) === 80 &&
      (bytes[2] & 0xff) === 68 &&
      (bytes[3] & 0xff) === 70 &&
      (bytes[4] & 0xff) === 45;

    if (!isPdfHeader) {
      return {
        ok: false,
        attachmentReceived: attachmentReceived,
        error: 'Decoded attachment does not start with a valid %PDF- header.',
      };
    }

    var pdfBlob = Utilities.newBlob(bytes, mimeType || 'application/pdf', filename);
    var blobBytes = pdfBlob ? pdfBlob.getBytes().length : 0;
    if (!pdfBlob || blobBytes === 0) {
      return {
        ok: false,
        attachmentReceived: attachmentReceived,
        error: 'Failed to construct PDF Blob for MailApp.',
      };
    }

    blobs.push(pdfBlob);
    filenames.push(filename);
    totalBytes += blobBytes;
  }

  if (requiresAttachment && blobs.length === 0) {
    return {
      ok: false,
      attachmentReceived: attachmentReceived,
      error: 'Required PDF attachment was not received or could not be processed for ' + action + '.',
    };
  }

  return {
    ok: true,
    attachmentReceived: attachmentReceived,
    blobs: blobs,
    filenames: filenames,
    totalBytes: totalBytes,
  };
}

/**
 * Authenticated trial cleanup helper (implemented for Phase 3 readiness).
 * - Defaults strictly to dryRun=true unless payload.dryRun === false AND payload.confirmCleanup === true.
 * - Requires an explicit selector (`targetEventIds`, `targetKeys`, or non-empty `matchPrefix`).
 * - Operates exclusively on `SENT_EVENT_*` properties and matching CacheService entries.
 * - Strictly preserves VERCEL_EMAIL_SECRET, EMAIL_CC_ADDRESS, and all unrelated properties.
 */
function handleTrialCleanup(payload, props) {
  var dryRun = payload.dryRun !== false;
  var confirmCleanup = payload.confirmCleanup === true;

  if (!dryRun && !confirmCleanup) {
    return jsonResponse({
      success: false,
      status: 'FAILED',
      action: 'cleanup_trial_sent_events',
      error: 'confirmCleanup=true is required when dryRun=false.',
    });
  }

  var targetEventIds = Array.isArray(payload.targetEventIds) ? payload.targetEventIds : [];
  var targetKeys = Array.isArray(payload.targetKeys) ? payload.targetKeys : [];
  var matchPrefix = typeof payload.matchPrefix === 'string' ? payload.matchPrefix.trim() : '';

  var explicitKeySet = {};
  var hasSelector = false;

  for (var i = 0; i < targetEventIds.length; i++) {
    var ev = String(targetEventIds[i] || '').trim();
    if (ev && VALID_EVENT_ID_REGEX.test(ev)) {
      explicitKeySet[EVENT_LOCK_PREFIX + ev] = true;
      hasSelector = true;
    }
  }

  for (var j = 0; j < targetKeys.length; j++) {
    var k = String(targetKeys[j] || '').trim();
    if (k.indexOf(EVENT_LOCK_PREFIX) === 0 && !RESERVED_SCRIPT_PROPERTIES[k]) {
      var evSuffix = k.slice(EVENT_LOCK_PREFIX.length);
      if (VALID_EVENT_ID_REGEX.test(evSuffix)) {
        explicitKeySet[k] = true;
        hasSelector = true;
      }
    }
  }

  if (matchPrefix) {
    if (!/^[a-zA-Z0-9_\-]{3,64}$/.test(matchPrefix)) {
      return jsonResponse({
        success: false,
        status: 'FAILED',
        action: 'cleanup_trial_sent_events',
        error: 'Invalid matchPrefix format.',
      });
    }
    hasSelector = true;
  }

  if (!hasSelector) {
    return jsonResponse({
      success: false,
      status: 'FAILED',
      action: 'cleanup_trial_sent_events',
      error: 'Cleanup requires explicit targetEventIds, targetKeys, or a valid matchPrefix.',
    });
  }

  var lock = LockService.getScriptLock();
  var lockAcquired = false;
  try {
    lock.waitLock(8000);
    lockAcquired = true;
  } catch (lockErr) {
    return jsonResponse({
      success: false,
      status: 'FAILED',
      action: 'cleanup_trial_sent_events',
      error: 'Could not acquire lock for trial cleanup.',
    });
  }

  try {
    var cache = CacheService.getScriptCache();
    var allProps = props.getProperties();
    var allKeys = Object.keys(allProps || {});
    var matchedKeys = [];
    var deletedKeys = [];
    var cacheClearedKeys = [];
    var preservedCount = 0;

    for (var m = 0; m < allKeys.length; m++) {
      var propKey = allKeys[m];
      if (RESERVED_SCRIPT_PROPERTIES[propKey] || propKey.indexOf(EVENT_LOCK_PREFIX) !== 0) {
        preservedCount += 1;
        continue;
      }

      var eventIdSuffix = propKey.slice(EVENT_LOCK_PREFIX.length);
      var isMatched =
        Boolean(explicitKeySet[propKey]) ||
        (matchPrefix && eventIdSuffix.indexOf(matchPrefix) === 0);

      if (!isMatched) {
        preservedCount += 1;
        continue;
      }

      matchedKeys.push(propKey);

      if (!dryRun) {
        props.deleteProperty(propKey);
        deletedKeys.push(propKey);
        cache.remove(propKey);
        cacheClearedKeys.push(propKey);
      }
    }

    // Ensure explicitly requested cache-only SENT_EVENT_* entries are also cleared on execute
    if (!dryRun) {
      var explicitList = Object.keys(explicitKeySet);
      for (var n = 0; n < explicitList.length; n++) {
        var expKey = explicitList[n];
        if (cacheClearedKeys.indexOf(expKey) === -1) {
          cache.remove(expKey);
          cacheClearedKeys.push(expKey);
        }
      }
    }

    Logger.log(
      '[SRMCON][AUDIT] action=cleanup_trial_sent_events dryRun=' +
        String(dryRun) +
        ' matchedCount=' +
        matchedKeys.length +
        ' deletedCount=' +
        deletedKeys.length +
        ' preservedCount=' +
        preservedCount
    );

    return jsonResponse({
      success: true,
      status: dryRun ? 'DRY_RUN' : 'CLEANED',
      service: SERVICE_NAME,
      version: SCRIPT_VERSION,
      action: 'cleanup_trial_sent_events',
      dryRun: dryRun,
      matchedCount: matchedKeys.length,
      matchedKeys: matchedKeys,
      deletedCount: deletedKeys.length,
      deletedKeys: deletedKeys,
      cacheClearedCount: cacheClearedKeys.length,
      preservedPropertyCount: preservedCount,
    });
  } finally {
    if (lockAcquired) {
      try {
        lock.releaseLock();
      } catch (ignoreRelease) {}
    }
  }
}

function logAuditEvent(entry) {
  var parts = [
    '[SRMCON][AUDIT]',
    'eventId=' + String(entry.eventId || 'none'),
    'instanceType=' + String(entry.instanceType || 'legacy'),
    'sourceInstanceId=' + String(entry.sourceInstanceId || 'none'),
    'action=' + String(entry.action || 'unknown'),
    'recipientCount=' + String(typeof entry.recipientCount === 'number' ? entry.recipientCount : 0),
    'ccIncluded=' + String(Boolean(entry.ccIncluded)),
    'attachmentIncluded=' + String(Boolean(entry.attachmentIncluded)),
    'outcome=' + String(entry.outcome || 'UNKNOWN'),
  ];
  if (typeof entry.attachmentCount === 'number') {
    parts.push('attachmentCount=' + String(entry.attachmentCount));
  }
  if (typeof entry.attachmentBytes === 'number') {
    parts.push('attachmentBytes=' + String(entry.attachmentBytes));
  }
  if (entry.sentAt) {
    parts.push('sentAt=' + String(entry.sentAt));
  }
  if (entry.reason) {
    parts.push('reason=' + String(entry.reason));
  }
  Logger.log(parts.join(' '));
}

function isValidSingleEmail(value) {
  if (!value || typeof value !== 'string') return false;
  var trimmed = value.trim();
  if (!trimmed || trimmed.indexOf(',') !== -1 || hasHeaderInjectionChars(trimmed)) {
    return false;
  }
  return EMAIL_REGEX.test(trimmed);
}

function hasHeaderInjectionChars(value) {
  return /[\r\n]/.test(String(value || ''));
}

function sanitizeFilename(name) {
  var cleaned = String(name || 'SRMCON_2027_Document.pdf').replace(/[\r\n\/\\]+/g, '_').trim();
  return cleaned || 'SRMCON_2027_Document.pdf';
}

function constantTimeEqual(a, b) {
  var strA = String(a || '');
  var strB = String(b || '');
  var maxLen = Math.max(strA.length, strB.length);
  var diff = strA.length ^ strB.length;
  for (var i = 0; i < maxLen; i++) {
    var codeA = i < strA.length ? strA.charCodeAt(i) : 0;
    var codeB = i < strB.length ? strB.charCodeAt(i) : 0;
    diff |= codeA ^ codeB;
  }
  return diff === 0;
}

function sanitizeErrorMessage(err, secret, fallback) {
  var raw = err && err.message ? String(err.message) : '';
  if (!raw) {
    return fallback || 'Unexpected error.';
  }
  var cleaned = raw.replace(/[\r\n]+/g, ' ').trim();
  if (secret && cleaned.indexOf(secret) !== -1) {
    cleaned = cleaned.split(secret).join('[REDACTED]');
  }
  return cleaned || fallback || 'Unexpected error.';
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}
