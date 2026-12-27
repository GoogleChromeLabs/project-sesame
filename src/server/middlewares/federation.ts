/*
 * @license
 * Copyright 2024 Google Inc. All rights reserved.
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
import jwt from 'jsonwebtoken';
import {
  FederationMap,
  FederationMappings,
} from '../libs/federation-mappings.ts';
import {
  extractGoogleIdToken,
  GOOGLE_IDP_ORIGIN,
  IdentityProvider,
  IdentityProviders,
  isPlainObject,
} from '../libs/identity-providers.ts';
import {compareUrls, getRequestContext} from '../libs/helpers.ts';
import {OAuth2Client} from 'google-auth-library';
import {Users} from '../libs/users.ts';
import {csrfCheck} from '../middlewares/common.ts';
import {apiAclCheck, ApiType, setSignedIn} from '../libs/session.ts';
import {SessionService} from '~project-sesame/server/libs/session.ts';
import {logger} from '../libs/logger.ts';

const router = Router();
export const googleClient = new OAuth2Client();
const MAX_TOKEN_BYTES = 16384;

router.use(csrfCheck);

/**
 * Get Identity Provider options.
 * @swagger
 * /federation/options:
 *   post:
 *     summary: Get IdP Options
 *     description: Returns a list of identity providers based on the provided URLs and a challenge nonce.
 *     tags: [Federation]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - urls
 *             properties:
 *               urls:
 *                 type: array
 *                 items:
 *                   type: string
 *     responses:
 *       200:
 *         description: IdP options and nonce
 *       400:
 *         description: Bad request
 *       404:
 *         description: No matching identity provider found
 */
router.post(
  '/options',
  apiAclCheck(ApiType.NoAuth),
  async (req: Request, res: Response): Promise<void> => {
    const options = {
      idps: [] as IdentityProvider[],
    };
    const idps: IdentityProvider[] = [];
    const {urls} = req.body ?? {};
    if (
      !Array.isArray(urls) ||
      urls.length > 50 ||
      !urls.every(u => typeof u === 'string' && u.trim().length > 0)
    ) {
      res.status(400).json({error: 'Invalid urls.'});
      return;
    }
    if (urls.length === 0) {
      res.json(options);
      return;
    }
    try {
      const {origin} = getRequestContext(req);
      for (const _url of urls) {
        const url = new URL(_url);
        const idp = await IdentityProviders.findByOrigin(url.toString());
        if (!idp) {
          res.status(404).json({error: 'No matching identity provider found.'});
          return;
        }
        idps.push(IdentityProviders.getClientOptions(idp, origin));
      }
      options.idps = idps;
      res.json(options);
    } catch (e: any) {
      logger.error(e);
      res.status(400).json({error: e.message});
    }
  }
);

/**
 * Fetches the list of federation mappings for the signed-in user.
 * This endpoint is used to retrieve the federation mappings associated with
 * the currently signed-in user. It returns an array of federation mapping
 * objects, each containing details about the federated identity and its
 * association with the user.
 * @swagger
 * /federation/mappings:
 *   get:
 *     summary: Get Federation Mappings
 *     description: Returns a list of federation mappings for the currently signed-in user.
 *     tags: [Federation]
 *     responses:
 *       200:
 *         description: List of federation mappings
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *       400:
 *         description: Error fetching mappings
 * @param req The Express Request object.
 * @param res The Express Response object, used to send the list of federation mappings.
 * @returns A Promise that resolves to the Express Response object containing the list of federation mappings.
 */
router.get(
  '/mappings',
  apiAclCheck(ApiType.SignedIn),
  async (req: Request, res: Response): Promise<void> => {
    const {user} = res.locals;
    try {
      const maps = await FederationMappings.findByUserId(user.id);
      res.json(maps);
    } catch (e: any) {
      logger.error(e);
      res.status(400).json({error: e.message});
    }
  }
);

/**
 * Verifies the ID token received from an identity provider.
 * This endpoint is used during the sign-in process when a user chooses to
 * sign in with a federated identity. It expects an ID token and the URL
 * of the identity provider.
 *
 * The function performs the following steps:
 * 1. Retrieves the expected nonce from the session for CSRF protection.
 * 2. Finds the registered identity provider based on the provided URL.
 * 3. Verifies the ID token using the appropriate verification method
 *    (e.g., Google's `verifyIdToken` or a generic JWT verification).
 * 4. Extracts the payload from the verified ID token.
 * 5. Checks if the payload contains an email address.
 * 6. Attempts to find an existing user in the database using the email.
 * 7. If a user is found, it checks for existing federation mappings for the
 *    issuer. If none exist, it creates a new mapping to associate the
 *    federated identity with the existing user.
 * 8. If no user is found, a new user is created using information from the
 *    ID token payload, and a federation mapping is created.
 * 9. Sets the user as signed in in the session.
 * 10. Responds with the user object upon successful verification and sign-in.
 * 11. Catches any errors during the process and responds with a 401 status
 *     and an error message.
 * @swagger
 * /federation/verifyIdToken:
 *   post:
 *     summary: Verify ID Token
 *     description: Verifies an ID token from a federated identity provider and signs the user in.
 *     tags: [Federation]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - token
 *               - url
 *             properties:
 *               token:
 *                 type: string
 *               url:
 *                 type: string
 *     responses:
 *       200:
 *         description: User signed in successfully
 *       401:
 *         description: ID token verification failed
 * @param req The Express Request object. The body is expected to contain `token` (the raw ID token string)
 *            and `url` (the URL string of the Identity Provider).
 * @param res The Express Response object, used to send the user object or an error.
 * @returns A Promise that resolves to the Express Response object.
 */
router.post(
  '/verifyIdToken',
  apiAclCheck(ApiType.SignIn),
  async (req: Request, res: Response): Promise<void> => {
    const {token: raw_token, url} = req.body ?? {};

    if (typeof url !== 'string' || !url.trim()) {
      res.status(400).json({error: 'Missing or invalid token or url.'});
      return;
    }

    let parsedIdpUrl: URL;
    try {
      parsedIdpUrl = new URL(url);
    } catch {
      res.status(400).json({error: 'Missing or invalid token or url.'});
      return;
    }
    if (
      parsedIdpUrl.protocol !== 'https:' &&
      parsedIdpUrl.protocol !== 'http:'
    ) {
      res.status(400).json({error: 'Missing or invalid token or url.'});
      return;
    }

    const isGoogleIdp = compareUrls(parsedIdpUrl.origin, GOOGLE_IDP_ORIGIN);
    const isStringToken =
      typeof raw_token === 'string' &&
      raw_token.trim().length > 0 &&
      Buffer.byteLength(raw_token, 'utf8') <= MAX_TOKEN_BYTES;
    let isStructuredGoogleToken = false;
    if (!isStringToken && isGoogleIdp && isPlainObject(raw_token)) {
      try {
        const serialized = JSON.stringify(raw_token);
        isStructuredGoogleToken =
          typeof serialized === 'string' &&
          Buffer.byteLength(serialized, 'utf8') <= MAX_TOKEN_BYTES;
      } catch {
        isStructuredGoogleToken = false;
      }
    }

    if (!isStringToken && !isStructuredGoogleToken) {
      res.status(400).json({error: 'Missing or invalid token or url.'});
      return;
    }

    const sessionService = new SessionService(req.session);
    const expected_nonce = sessionService.getChallenge();

    if (!expected_nonce || typeof expected_nonce !== 'string') {
      logger.error('Invalid nonce:', expected_nonce);
      res.status(400).json({error: 'Invalid nonce.'});
      return;
    }

    // Consume challenge immediately so it cannot be replayed across attempts.
    sessionService.deleteChallenge();

    try {
      const idp = await IdentityProviders.findByOrigin(url);

      if (!idp) {
        const message = 'Identity provider not found.';
        logger.error(message);
        throw new Error(message);
      }

      let payload;
      if (compareUrls(idp.origin, GOOGLE_IDP_ORIGIN)) {
        const idToken = extractGoogleIdToken(raw_token);
        const ticket = await googleClient.verifyIdToken({
          idToken,
          audience: idp.clientId,
        });
        payload = ticket.getPayload();
        if (!payload || payload.nonce !== expected_nonce) {
          throw new Error('Nonce mismatch in ID token.');
        }
        if (payload.email_verified !== true) {
          throw new Error('Email is not verified.');
        }
      } else {
        if (typeof raw_token !== 'string') {
          throw new Error('Invalid ID token format.');
        }
        logger.debug('Verifying ID Token', {
          token: raw_token,
          secret: idp.secret,
          origin: idp.origin,
          nonce: expected_nonce,
          clientId: idp.clientId,
        });
        payload = <FederationMap>jwt.verify(raw_token, idp.secret, {
          algorithms: ['HS256'],
          issuer: idp.origin,
          nonce: expected_nonce,
          audience: idp.clientId,
        });
        /*
          Example JWT:
          {
            "iss": "https://sesame-identity-provider.appspot.com",
            "sub": "9KfiqUb2N0fhlffvzhO3DoZl2WipjVDhjgefWDzR1Rw",
            "aud": "https://identity-demos.dev",
            "nonce": "81805668362",
            "exp": 1706941073707,
            "iat": 1706854673707,
            "name": "Elisa Beckett",
            "email": "demo@example.com",
            "given_name": "Elisa",
            "family_name": "Beckett",
            "picture": "https://gravatar.com/avatar/e0c52c473bfcdb168d3b183699668f96a4fa1ac19534b8e96fe215dcaf36ef02?size=256"
          }
        */
      }

      if (!payload?.email || !Users.isValidUsername(payload.email)) {
        const message = '`email` is missing or invalid in the ID token.';
        logger.error(message);
        throw new Error(message);
      }

      // Find a matching user by querying with the email address
      let user = await Users.findByUsername(payload.email);
      if (user && payload.iss) {
        const maps = await FederationMappings.findByIssuer(
          payload.iss,
          user.id
        );
        if (maps.length === 0) {
          // If the email address matches, merge the user.
          await FederationMappings.create(user.id, payload);
        } else {
          // TODO: Think about how each IdP provided properties match against RP's.
          logger.warn('More than 1 federation mappings found:', maps);
        }
      } else {
        // If the user does not exist yet, create a new user.
        const safeDisplayName = Users.isValidDisplayName(payload.name)
          ? Users.normalizeDisplayName(payload.name)
          : undefined;
        let safePicture: string | undefined;
        if (
          typeof payload.picture === 'string' &&
          payload.picture.length <= 2048
        ) {
          try {
            const picUrl = new URL(payload.picture);
            if (picUrl.protocol === 'https:') {
              safePicture = picUrl.toString();
            }
          } catch {
            safePicture = undefined;
          }
        }
        user = await Users.create(payload.email, {
          email: payload.email,
          ...(safeDisplayName ? {displayName: safeDisplayName} : {}),
          ...(safePicture ? {picture: safePicture} : {}),
        });
        await FederationMappings.create(user.id, payload);
      }

      // Set the user as a signed in status
      await setSignedIn(user, req, res);

      res.status(200).json(user);
    } catch (error: any) {
      logger.error(error.message);
      res.status(401).json({error: 'ID token verification failed.'});
    }
  }
);

/**
 * Verify SD-JWT.
 * @swagger
 * /federation/verifySdJwt:
 *   post:
 *     summary: Verify SD-JWT
 *     description: Verifies an SD-JWT (mock implementation).
 *     tags: [Federation]
 *     responses:
 *       200:
 *         description: Verified successfully
 */
router.post(
  '/verifySdJwt',
  apiAclCheck(ApiType.SignIn),
  async (req: Request, res: Response): Promise<void> => {
    // Respond with static result for now.
    // TODO: Implement SD-JWT parser
    const payload = {
      iss: 'https://issuer.sgo.to',
      email: 'me@sgo.to',
      name: 'Sam Goto',
      picture:
        'https://www.gravatar.com/avatar/e09dfabed7f7cf97dbccad33b1769000?s=200',
    };

    // Find a matching user by querying with the email address
    // TODO: Beware that the email is verified.
    let user = await Users.findByUsername(payload.email);
    if (user && payload.iss) {
      const maps = await FederationMappings.findByIssuer(payload.iss, user.id);
      if (maps.length === 0) {
        // If the email address matches, merge the user.
        await FederationMappings.create(user.id, payload);
      } else {
        // TODO: Think about how each IdP provided properties match against RP's.
        logger.warn('More than 1 federation mappings found:', maps);
      }
    } else {
      // If the user does not exist yet, create a new user.
      user = await Users.create(payload.email, {
        email: payload.email,
        displayName: payload.name,
        picture: payload.picture,
      });
      await FederationMappings.create(user.id, payload);
    }

    // Set the user as a signed in status
    await setSignedIn(user, req, res);
    res.json({});
  }
);

/**
 * Returns a list of IdP URLs based on the environment.
 * @swagger
 * /federation/idp-list:
 *   get:
 *     summary: List IdPs
 *     description: Returns a list of available Identity Provider URLs.
 *     tags: [Federation]
 *     parameters:
 *       - in: query
 *         name: primary
 *         schema:
 *           type: boolean
 *         description: If true, returns only the primary IdP URL.
 *       - in: query
 *         name: origin
 *         schema:
 *           type: string
 *         description: Filters IdP URLs by origin.
 *     responses:
 *       200:
 *         description: List of IdP URLs
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: string
 */
router.get(
  '/idp-list',
  apiAclCheck(ApiType.NoAuth),
  (req: Request, res: Response): void => {
    const primaryOnly = req.query.primary === 'true';
    const origin =
      typeof req.query.origin === 'string' ? req.query.origin : undefined;

    let idpUrls = IdentityProviders.getOrigins(primaryOnly);
    if (origin) {
      idpUrls = idpUrls.filter(url => url === origin);
    }

    res.json(idpUrls);
  }
);

export {router as federation};
