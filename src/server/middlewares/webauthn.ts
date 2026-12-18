/*
 * @license
 * Copyright 2023 Google Inc. All rights reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License
 */
import {Router, Request, Response} from 'express';
import {logger} from '~project-sesame/server/libs/logger.ts';
const router = Router();
// import crypto from 'crypto';
import {
  AuthenticationResponseJSON,
  AuthenticatorAssertionResponseJSON,
  Base64URLString,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  PQCNotSupportedError,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
  VerifiedAuthenticationResponse,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  WebAuthnCredential,
} from '@simplewebauthn/server';
import {isoBase64URL} from '@simplewebauthn/server/helpers';
import {config} from '~project-sesame/server/config.ts';
import {
  CredentialAlreadyExistsError,
  PublicKeyCredentials,
  SesamePublicKeyCredential,
} from '~project-sesame/server/libs/public-key-credentials.ts';
import {Users} from '~project-sesame/server/libs/users.ts';
import {csrfCheck, getTime} from '~project-sesame/server/middlewares/common.ts';
import {
  apiAclCheck,
  ApiType,
  UserSignInStatus,
  setSignedIn,
} from '~project-sesame/server/libs/session.ts';

import {SessionService} from '~project-sesame/server/libs/session.ts';
import {getRequestContext} from '~project-sesame/server/libs/helpers.ts';
import aaguids from '~project-sesame/shared/public/aaguids.json' with {type: 'json'};

interface AAGUIDs {
  [key: string]: {
    name: string;
    icon_light?: string;
  };
}

router.use(csrfCheck);

/**
 * Respond with a list of stored credentials.
 * @swagger
 * /webauthn/getKeys:
 *   post:
 *     summary: Get Credentials
 *     description: Returns a list of registered passkeys for the signed-in user.
 *     tags: [WebAuthn]
 *     responses:
 *       200:
 *         description: List of credentials
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 rpId:
 *                   type: string
 *                 userId:
 *                   type: string
 *                 credentials:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       id:
 *                         type: string
 *                       type:
 *                         type: string
 *                       transports:
 *                         type: array
 *                         items:
 *                           type: string
 *                       providerIcon:
 *                         type: string
 */
router.post(
  '/getKeys',
  apiAclCheck(ApiType.SignedIn),
  async (req: Request, res: Response): Promise<void> => {
    const {user} = res.locals;
    const credentials = await PublicKeyCredentials.findByPasskeyUserId(
      user.passkeyUserId
    );
    const {rpId} = getRequestContext(req);
    const userId = user.passkeyUserId;
    if (credentials && credentials.length > 0) {
      for (const credential of credentials) {
        const aaguid =
          credential.aaguid ?? '00000000-0000-0000-0000-000000000000';
        const entry =
          (aaguids as AAGUIDs)[aaguid] ||
          (aaguids as AAGUIDs)['00000000-0000-0000-0000-000000000000'];
        credential.providerIcon = entry?.icon_light || '/images/laptop.svg';
      }
    }
    res.json({rpId, userId, credentials});
  }
);

/**
 * Validates that a credential ID is a non-empty Base64URL string within
 * WebAuthn Level 3 (1,023 raw bytes / 1,364 Base64URL chars) and Firestore
 * document ID bounds, excluding Firestore-reserved `__.*__` names.
 *
 * @param credId - The candidate credential ID value.
 * @returns `true` if `credId` is a valid Base64URL credential ID.
 */
function isValidCredentialId(credId: unknown): credId is Base64URLString {
  return (
    typeof credId === 'string' &&
    credId.length >= 1 &&
    credId.length <= 1364 &&
    !/^__.*__$/.test(credId) &&
    /^[A-Za-z0-9_-]+$/.test(credId)
  );
}

/**
 * Update the name of a passkey.
 * @swagger
 * /webauthn/renameKey:
 *   post:
 *     summary: Rename Passkey
 *     description: Updates the name of an existing passkey.
 *     tags: [WebAuthn]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - credId
 *               - newName
 *             properties:
 *               credId:
 *                 type: string
 *               newName:
 *                 type: string
 *     responses:
 *       200:
 *         description: Passkey renamed
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 id:
 *                   type: string
 *                 name:
 *                   type: string
 *       400:
 *         description: Invalid request parameters
 *       401:
 *         description: Unauthorized
 */
router.post(
  '/renameKey',
  apiAclCheck(ApiType.Sensitive),
  async (req: Request, res: Response): Promise<void> => {
    const {credId, newName} = req.body ?? {};
    if (!isValidCredentialId(credId)) {
      res.status(400).json({error: 'Invalid credential ID.'});
      return;
    }
    if (!Users.isValidDisplayName(newName)) {
      res.status(400).json({error: 'Invalid credential name.'});
      return;
    }
    const {user} = res.locals;
    const credential = await PublicKeyCredentials.findById(credId);
    if (
      !user ||
      !user.passkeyUserId ||
      !credential ||
      user.passkeyUserId !== credential.passkeyUserId
    ) {
      res.status(401).json({error: 'User not authorized.'});
      return;
    }
    credential.name = Users.normalizeDisplayName(newName);
    await PublicKeyCredentials.update(credential);
    res.json(credential);
  }
);

/**
 * Removes a credential id attached to the user.
 * Responds with empty JSON `{}`.
 * @swagger
 * /webauthn/removeKey:
 *   post:
 *     summary: Remove Passkey
 *     description: Deletes a specific passkey owned by the signed-in user.
 *     tags: [WebAuthn]
 *     parameters:
 *       - in: query
 *         name: credId
 *         schema:
 *           type: string
 *         required: true
 *         description: Credential ID to remove
 *     responses:
 *       200:
 *         description: Passkey removed
 *       400:
 *         description: Invalid credential ID
 *       401:
 *         description: Unauthorized
 */
router.post(
  '/removeKey',
  apiAclCheck(ApiType.Sensitive),
  async (req: Request, res: Response): Promise<void> => {
    const credId = req.query.credId;
    if (!isValidCredentialId(credId)) {
      res.status(400).json({error: 'Invalid credential ID.'});
      return;
    }

    const {user} = res.locals;
    const credential = await PublicKeyCredentials.findById(credId);
    if (
      !user ||
      !user.passkeyUserId ||
      !credential ||
      user.passkeyUserId !== credential.passkeyUserId
    ) {
      res.status(401).json({error: 'User not authorized.'});
      return;
    }

    await PublicKeyCredentials.remove(credId);

    res.json({});
  }
);

/**
 * Start creating a new passkey by serving registration options.
 * @swagger
 * /webauthn/registerRequest:
 *   post:
 *     summary: Start Passkey Registration
 *     description: Generates registration options for creating a new passkey.
 *     tags: [WebAuthn]
 *     parameters:
 *       - in: query
 *         name: non_platform
 *         schema:
 *           type: boolean
 *         description: Allow cross-platform authenticators
 *     responses:
 *       200:
 *         description: Registration options
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 challenge:
 *                   type: string
 *                 rp:
 *                   type: object
 *                 user:
 *                   type: object
 *                 pubKeyCredParams:
 *                   type: array
 *                   items:
 *                     type: object
 *                 timeout:
 *                   type: integer
 *                 attestation:
 *                   type: string
 *                 excludeCredentials:
 *                   type: array
 *                   items:
 *                     type: object
 *                 authenticatorSelection:
 *                   type: object
 *       400:
 *         description: Session error
 */
router.post(
  '/registerRequest',
  apiAclCheck(ApiType.PasskeyRegistration),
  async (req: Request, res: Response): Promise<void> => {
    let passkeyUserId, username, displayName;
    const non_platform = 'non_platform' in req.query;
    if (res.locals.signin_status === UserSignInStatus.SigningUp) {
      username = res.locals.username;
      const signup_user = new SessionService(req.session).getSigningUp();
      if (!signup_user) {
        res.status(400).send({
          error: "Sign-up session doesn't contain a `signup_user` object",
        });
        return;
      }
      displayName = signup_user?.displayName || username;
      passkeyUserId = signup_user.passkeyUserId;
    } else if (res.locals.signin_status >= UserSignInStatus.SignedIn) {
      const {user} = res.locals;
      passkeyUserId = user.passkeyUserId;
      username = user.username;
      displayName = user.displayName;
    }

    try {
      // Create `excludeCredentials` from a list of stored credentials.
      const excludeCredentials = [];
      const credentials =
        await PublicKeyCredentials.findByPasskeyUserId(passkeyUserId);
      for (const cred of credentials || []) {
        excludeCredentials.push({
          id: cred.id,
          type: 'public-key',
          transports: cred.transports,
        });
      }
      // Set `authenticatorSelection`.
      const authenticatorSelection = {
        authenticatorAttachment: 'platform',
        requireResidentKey: true,
      } as AuthenticatorSelectionCriteria;

      // If non-platform is specified, allow security keys
      if (non_platform) {
        delete authenticatorSelection.authenticatorAttachment;
      }

      const attestationType = 'none';
      const {rpId} = getRequestContext(req);

      // Use SimpleWebAuthn's handy function to create registration options.
      const options = await generateRegistrationOptions({
        rpName: config.project_name,
        rpID: rpId,
        userID: isoBase64URL.toBuffer(passkeyUserId),
        userName: username,
        userDisplayName: displayName || username,
        // Prompt users for additional information about the authenticator.
        attestationType,
        // Prevent users from re-registering existing authenticators
        excludeCredentials,
        authenticatorSelection,
      });

      // Keep the challenge value in a session.
      new SessionService(req.session).setChallenge(options.challenge);

      // Respond with the registration options.
      res.json(options);
    } catch (error: any) {
      console.error(error);
      res.status(400).json({error: error.message});
    }
  }
);

/**
 * Verify passkey registration response.
 * @swagger
 * /webauthn/registerResponse:
 *   post:
 *     summary: Finish Passkey Registration
 *     description: Verifies the registration response and creates the passkey.
 *     tags: [WebAuthn]
 *     parameters:
 *       - in: query
 *         name: type
 *         schema:
 *           type: string
 *         description: Type of credential (e.g., 'rc')
 *       - in: query
 *         name: conditional
 *         schema:
 *           type: boolean
 *         description: If true, user presence is not required (conditional UI)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - id
 *               - rawId
 *               - response
 *               - type
 *               - clientExtensionResults
 *             properties:
 *               id:
 *                 type: string
 *               rawId:
 *                 type: string
 *               type:
 *                 type: string
 *                 enum: [public-key]
 *               authenticatorAttachment:
 *                 type: string
 *                 enum: [platform, cross-platform]
 *               response:
 *                 type: object
 *                 required:
 *                   - clientDataJSON
 *                   - attestationObject
 *                 properties:
 *                   clientDataJSON:
 *                     type: string
 *                   attestationObject:
 *                     type: string
 *                   transports:
 *                     type: array
 *                     items:
 *                       type: string
 *                   authenticatorData:
 *                     type: string
 *                   publicKeyAlgorithm:
 *                     type: integer
 *                   publicKey:
 *                     type: string
 *               clientExtensionResults:
 *                 type: object
 *     responses:
 *       200:
 *         description: Passkey registered successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 id:
 *                   type: string
 *                 username:
 *                   type: string
 *                 displayName:
 *                   type: string
 *                 picture:
 *                   type: string
 *       400:
 *         description: Verification failed
 *       409:
 *         description: Credential ID is already registered
 */
router.post(
  '/registerResponse',
  apiAclCheck(ApiType.PasskeyRegistration),
  async (req: Request, res: Response): Promise<void> => {
    let user, passkeyUserId;
    const {type} = req.query;
    const {username, signin_status} = res.locals;
    const signup_user = new SessionService(req.session).getSigningUp();
    if (signin_status === UserSignInStatus.SigningUp) {
      if (!signup_user) {
        res.status(400).send({
          error: "Sign-up session doesn't contain a `signup_user` object",
        });
        return;
      }
      passkeyUserId = signup_user.passkeyUserId;
    } else if (signin_status >= UserSignInStatus.SignedIn) {
      user = res.locals.user;
      passkeyUserId = user.passkeyUserId;
    }

    // Set expected values.
    const conditional = 'conditional' in req.query;
    const response = (req.body ?? {}) as RegistrationResponseJSON;
    const expectedChallenge = new SessionService(req.session).getChallenge();
    const {rpId: expectedRPID, associatedOrigins: expectedOrigin} =
      getRequestContext(req);

    logger.debug('WebAuthn registration response', response);

    try {
      if (!expectedChallenge) {
        res.status(400).send({error: 'Invalid challenge'});
        return;
      }

      if (
        !isValidCredentialId(response?.id) ||
        typeof response?.response !== 'object' ||
        response.response === null
      ) {
        new SessionService(req.session).deleteChallenge();
        res.status(400).send({error: 'Invalid registration response.'});
        return;
      }

      // Use SimpleWebAuthn's handy function to verify the registration request.
      const verification = await verifyRegistrationResponse({
        response,
        expectedChallenge,
        expectedOrigin,
        expectedRPID,
        requireUserPresence: !conditional,
        requireUserVerification: false,
      });

      const {verified, registrationInfo} = verification;

      // If the verification failed, throw.
      if (!verified || !registrationInfo) {
        new SessionService(req.session).deleteChallenge();
        throw new Error('User verification failed.');
      }

      const {credential} = registrationInfo;
      if (!credential.id) {
        throw new Error('Credential ID is required.');
      }

      // Per WebAuthn Section 7.1 step 26, reject registration if the credential ID
      // is already registered to any user (same user or another user) to prevent
      // credential overwrite and account takeover.
      const existingCredential = await PublicKeyCredentials.findById(
        credential.id
      );
      if (existingCredential) {
        throw new CredentialAlreadyExistsError();
      }

      const {
        aaguid,
        credentialType,
        userVerified,
        credentialDeviceType,
        credentialBackedUp,
      } = registrationInfo;

      // Base64URL encode ArrayBuffers.
      const base64PublicKey = isoBase64URL.fromBuffer(
        credential.publicKey
      ) as Base64URLString;

      const aaguid_item = (aaguids as AAGUIDs)[aaguid];
      let _aaguid = aaguid;
      let name = '';

      if (type === 'rc') {
        _aaguid = 'restore-credential';
        name = 'Restore Credential';
      } else if (!credentialBackedUp) {
        // If the passkey is not synced
        if (response.authenticatorAttachment === 'cross-platform') {
          // And if the passkey is a roaming authenticator
          name = 'Security key';
        } else {
          // If the passkey is a platform authenticator
          name = aaguid_item?.name || req.useragent?.platform || 'Unknown';
        }
      } else if (
        aaguid === undefined ||
        aaguid === '00000000-0000-0000-0000-000000000000'
      ) {
        // If the passkey is synced, but AAGUID is unkonwn
        _aaguid = '00000000-0000-0000-0000-000000000000';
        name = req.useragent?.platform || 'Unknown';
      } else if (!aaguid_item) {
        // If the passkey is synced, but AAGUID isn't included in the list
        _aaguid = '00000000-0000-0000-0000-000000000000';
        name = req.useragent?.platform || 'Unknown';
      } else {
        // The passkey is synced and AAGUID is found in the list
        name = aaguid_item.name;
      }

      // Store the newly registered credential atomically to prevent race-condition overwrites.
      await PublicKeyCredentials.create({
        id: credential.id,
        passkeyUserId: passkeyUserId,
        name,
        credentialPublicKey: base64PublicKey,
        credentialType,
        aaguid: _aaguid,
        transports: response.response.transports || [],
        userVerified,
        credentialDeviceType,
        credentialBackedUp,
        registeredAt: getTime(),
      } as SesamePublicKeyCredential);

      // Delete the challenge from the session.
      new SessionService(req.session).deleteChallenge();

      // If this is a sign-up, create a new user
      if (signin_status === UserSignInStatus.SigningUp) {
        user = await Users.create(username, signup_user);
        await setSignedIn(user, req, res);
      }

      // Respond with the user information.
      res.json(user);
    } catch (error: unknown) {
      new SessionService(req.session).deleteChallenge();

      console.error(error);
      const status = error instanceof CredentialAlreadyExistsError ? 409 : 400;
      const message =
        error instanceof Error ? error.message : 'Registration failed.';
      res.status(status).send({error: message});
    }
  }
);

/**
 * Start authenticating the user.
 * @swagger
 * /webauthn/signinRequest:
 *   post:
 *     summary: Start Sign-in
 *     description: Generates authentication options for signing in a user.
 *     tags: [WebAuthn]
 *     responses:
 *       200:
 *         description: Authentication options
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 challenge:
 *                   type: string
 *                 timeout:
 *                   type: integer
 *                 rpId:
 *                   type: string
 *                 allowCredentials:
 *                   type: array
 *                   items:
 *                     type: object
 *                 userVerification:
 *                   type: string
 *       404:
 *         description: No credentials found
 *       500:
 *         description: Server error
 */
router.post(
  '/signinRequest',
  apiAclCheck(ApiType.NoAuth),
  async (req: Request, res: Response): Promise<void> => {
    const allowCredentials: PublicKeyCredentialDescriptorJSON[] = [];

    // For reauthentication
    if (res.locals.signin_status >= UserSignInStatus.SignedIn) {
      const credentials = await PublicKeyCredentials.findByPasskeyUserId(
        res.locals.user.passkeyUserId
      );
      if (!credentials?.length) {
        res.status(404).json({error: 'No credentials found to sign in with.'});
        return;
      }

      for (let cred of credentials) {
        allowCredentials.push({
          id: cred.id,
          type: 'public-key',
          transports: cred.transports,
        });
      }
    }
    try {
      const {rpId} = getRequestContext(req);
      // Use SimpleWebAuthn's handy function to create a new authentication request.
      const options = await generateAuthenticationOptions({
        rpID: rpId,
        allowCredentials,
      });

      const challenge = new SessionService(req.session).getChallenge();
      if (!challenge) {
        // Keep the challenge value in a session.
        new SessionService(req.session).setChallenge(options.challenge);
      } else {
        // Overwrite the challenge value from the existing session.
        options.challenge = challenge;
      }

      res.json(options);
    } catch (error: any) {
      console.error(error);

      res.status(500).json({error: error.message});
    }
  }
);

/**
 * Verify the authentication request.
 * @swagger
 * /webauthn/signinResponse:
 *   post:
 *     summary: Finish Sign-in
 *     description: Verifies the authentication response and signs the user in.
 *     tags: [WebAuthn]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - id
 *               - rawId
 *               - response
 *               - type
 *               - clientExtensionResults
 *             properties:
 *               id:
 *                 type: string
 *               rawId:
 *                 type: string
 *               type:
 *                 type: string
 *                 enum: [public-key]
 *               authenticatorAttachment:
 *                 type: string
 *                 enum: [platform, cross-platform]
 *               response:
 *                 type: object
 *                 required:
 *                   - clientDataJSON
 *                   - authenticatorData
 *                   - signature
 *                 properties:
 *                   clientDataJSON:
 *                     type: string
 *                   authenticatorData:
 *                     type: string
 *                   signature:
 *                     type: string
 *                   userHandle:
 *                     type: string
 *               clientExtensionResults:
 *                 type: object
 *     responses:
 *       200:
 *         description: Signed in successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 id:
 *                   type: string
 *                 username:
 *                   type: string
 *                 displayName:
 *                   type: string
 *                 picture:
 *                   type: string
 *       401:
 *         description: Verification failed
 *       404:
 *         description: Credential not found
 *       500:
 *         description: Server error
 */
router.post(
  '/signinResponse',
  apiAclCheck(ApiType.NoAuth),
  async (req: Request, res: Response): Promise<void> => {
    // Set expected values.
    const response = (req.body ?? {}) as AuthenticationResponseJSON;
    const expectedChallenge = new SessionService(req.session).getChallenge();
    const {rpId: expectedRPID, associatedOrigins: expectedOrigin} =
      getRequestContext(req);
    // Cross-origin iframe responses (e.g. the IdP iframe embedded by
    // `/passkey-iframe`) carry `crossOrigin: true` and the embedding page's
    // `topOrigin`. Since SimpleWebAuthn v14, `verifyAuthenticationResponse()`
    // rejects such responses unless `topOrigin` is one of `expectedTopOrigin`,
    // so only the origins allowed to embed this server (CSP `frame-ancestors`)
    // are accepted. Same-origin responses are unaffected. When no embedders are
    // configured, pass `undefined` so cross-origin responses are rejected with
    // an explicit "`expectedTopOrigin` was not specified" error.
    const expectedTopOrigin = config.csp.frame_ancestors.length
      ? config.csp.frame_ancestors
      : undefined;

    logger.debug('WebAuthn sign-in response', response);

    try {
      if (!expectedChallenge) {
        logger.error('Challenge was undefined.');
        res.status(401).json({error: 'Invalid challenge.'});
        return;
      }

      if (
        !isValidCredentialId(response?.id) ||
        typeof response?.response !== 'object' ||
        response.response === null
      ) {
        new SessionService(req.session).deleteChallenge();
        res.status(400).json({error: 'Invalid authentication response.'});
        return;
      }

      // If the matching public key is not found, return an error
      const cred = await PublicKeyCredentials.findById(response.id);
      if (!cred) {
        logger.error('Matching credential ID not found.', response.id);
        new SessionService(req.session).deleteChallenge();
        res
          .status(404)
          .json({error: 'Matching credential not found on the server.'});
        return;
      }

      // If the user is already signed in and passkey user ID doesn't match,
      // return an error.
      if (
        res.locals.user &&
        res.locals.user.passkeyUserId !== cred.passkeyUserId
      ) {
        logger.error(
          'Passkey user ID does not match the user.',
          cred.passkeyUserId
        );
        new SessionService(req.session).deleteChallenge();
        res.status(400).json({error: 'Wrong sign-in account.'});
        return;
      }

      // Find the matching user from the user ID contained in the credential.
      const user = await Users.findByPasskeyUserId(cred.passkeyUserId);
      if (!user) {
        logger.error('Matching passkey user ID not found.', cred.passkeyUserId);
        new SessionService(req.session).deleteChallenge();
        res.status(401).json({error: 'User not found.'});
        return;
      }

      // Decode ArrayBuffers and construct a credential. Default missing
      // counters to 0 for stored credentials without `counter`, as
      // `@simplewebauthn/server` >=14.2.0 rejects non-numeric counters.
      const credential: WebAuthnCredential = {
        id: cred.id,
        publicKey: isoBase64URL.toBuffer(cred.credentialPublicKey),
        counter: cred.counter ?? 0,
        transports: cred.transports,
      };

      // Use SimpleWebAuthn's handy function to verify the authentication request.
      let verification: VerifiedAuthenticationResponse;
      try {
        verification = await verifyAuthenticationResponse({
          response,
          expectedChallenge,
          expectedOrigin,
          expectedTopOrigin,
          expectedRPID,
          credential,
          requireUserVerification: false,
        });
      } catch (error: unknown) {
        if (error instanceof PQCNotSupportedError) {
          throw error;
        }
        const message =
          error instanceof Error
            ? error.message
            : 'Authentication verification failed';
        logger.error(error instanceof Error ? error : message);
        new SessionService(req.session).deleteChallenge();
        res.status(401).json({error: message});
        return;
      }

      const {verified, authenticationInfo} = verification;

      // If the authentication failed, throw.
      if (!verified) {
        logger.error('Signature verification failed.');
        new SessionService(req.session).deleteChallenge();
        res.status(401).json({error: 'User verification failed.'});
        return;
      }

      // TODO: Use the `uv` flag as the risk signal.

      // Update the last used timestamp.
      cred.lastUsedAt = getTime();
      await PublicKeyCredentials.update(cred);

      // Set the user as a signed in status
      await setSignedIn(user, req, res);

      res.json(user);
    } catch (error: any) {
      logger.error(error.message);
      new SessionService(req.session).deleteChallenge();

      console.error(error);
      res.status(500).json({error: error.message});
    }
  }
);

export {router as webauthn};
