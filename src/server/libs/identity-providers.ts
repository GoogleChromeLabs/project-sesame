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

import {config} from '../config.ts';
import {compareUrls} from './helpers.ts';

export const GOOGLE_IDP_ORIGIN = 'https://accounts.google.com';

export interface IdentityProvider {
  name: string;
  iconURL?: string;
  origin: string;
  configURL: string;
  clientId: string;
  secret: string;
  params?: Record<string, string>;
}

/**
 * Extracts the raw Google OIDC ID token (JWT) from a FedCM credential token.
 *
 * On Chrome/Edge 132+, Google's `/o/fedcm/authorization` endpoint returns a
 * JSON-serialized OAuth response object (e.g. `{"id_token":"<jwt>"}`) as
 * `IdentityCredential.token`, whereas legacy `/gsi/fedcm/issue` responses
 * return the raw JWT string directly.
 *
 * @param rawToken - The `token` string received from FedCM.
 * @returns The raw JWT string ready for `OAuth2Client.verifyIdToken()`.
 * @throws {Error} If `rawToken` is a JSON object missing a valid `id_token`.
 */
export function extractGoogleIdToken(rawToken: string): string {
  const trimmed = rawToken.trim();
  if (!trimmed.startsWith('{')) {
    return rawToken;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('Malformed JSON in Google ID token payload.');
  }

  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    Object.hasOwn(parsed, 'id_token')
  ) {
    const idToken = (parsed as Record<string, unknown>).id_token;
    if (typeof idToken === 'string' && idToken.trim().length > 0) {
      return idToken.trim();
    }
  }

  throw new Error('Missing `id_token` in Google FedCM response payload.');
}

export class IdentityProviders {
  static idps: IdentityProvider[] = config.supported_idps.map((idp: any) => ({
    ...idp,
    clientId: idp.clientId || config.origin,
  }));

  /**
   * Builds a sanitized client-facing copy of an Identity Provider record.
   *
   * Strips the shared secret and populates required OAuth FedCM parameters
   * (`response_type`, `scope`, and `ss_domain`) for Google's
   * `/o/fedcm/authorization` endpoint when not already specified in config.
   *
   * @param idp - The registered Identity Provider record.
   * @param rpOrigin - The calling Relying Party origin for `ss_domain`.
   * @returns A cloned `IdentityProvider` safe to return from `/federation/options`.
   */
  static getClientOptions(
    idp: IdentityProvider,
    rpOrigin?: string
  ): IdentityProvider {
    const clientIdp = structuredClone(idp);
    clientIdp.secret = '';

    if (compareUrls(clientIdp.origin, GOOGLE_IDP_ORIGIN)) {
      const googleDefaults: Record<string, string> = {
        response_type: 'id_token',
        scope: 'openid email profile',
        ...(rpOrigin ? {ss_domain: rpOrigin} : {}),
      };
      clientIdp.params = {
        ...googleDefaults,
        ...clientIdp.params,
      };
    }

    return clientIdp;
  }

  /**
   * Finds a registered Identity Provider by comparing full HTTP(S) origins.
   *
   * @param url - The Identity Provider URL or origin to look up.
   * @returns A cloned `IdentityProvider` record if registered, or `undefined`.
   */
  static async findByOrigin(
    url: unknown
  ): Promise<IdentityProvider | undefined> {
    if (typeof url !== 'string' || !url.trim()) {
      return undefined;
    }
    const idp = IdentityProviders.idps.find(idp =>
      compareUrls(idp.origin, url)
    );
    return structuredClone(idp);
  }

  static getPrimaryOrigin(): string | undefined {
    if (config.primary_idp_origin) {
      const primary = this.idps.find(
        idp => idp.origin === config.primary_idp_origin
      );
      if (primary) {
        return primary.origin;
      }
      return config.primary_idp_origin;
    }
    return this.idps[0]?.origin;
  }

  static getOrigins(primaryOnly: boolean = false): string[] {
    if (primaryOnly) {
      const primary = this.getPrimaryOrigin();
      return primary ? [primary] : [];
    }
    return this.idps.map(idp => idp.origin);
  }
}
