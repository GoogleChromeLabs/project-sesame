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

import {$, post} from '~project-sesame/client/helpers/index';
import type {User} from '~project-sesame/server/libs/users';

/**
 * Options for FedCM authentication and delegation.
 */
export interface FedCmOptions {
  mode?: 'active' | 'passive';
  loginHint?: string;
  context?: string;
  nonce?: string;
  format?: string;
  fields?: string[];
  mediation?: 'silent' | 'optional' | 'required';
  params?: object;
}

// This is almost identical to the IdentityProvider class at https://sesame-identity-provider.appspot.com/fedcm.js.
// Copied here since some integration needs custom implementation on the RP side.
// ex: unified auth with password, multiple IdPs, etc.
/**
 * Helper class for interacting with the Identity Provider (IdP) via FedCM.
 * This class handles initialization, sign-in, and attribute delegation.
 */
export class SesameIdP {
  /** List of IdP URLs to initialize with. */
  urls: string[] = [];

  /** List of resolved IdP configurations. */
  idps: {
    origin: string;
    configURL: string;
    clientId: string;
    params?: Record<string, unknown>;
  }[] = [];

  /**
   * Creates an instance of SesameIdP.
   * @param urls List of IdP URLs to initialize with.
   */
  constructor(urls: string[] = []) {
    for (const url of urls) {
      this.urls.push(new URL(url).toString());
    }
  }

  /**
   * Initializes the IdP by fetching configuration options from the server.
   * Resolves the config URLs and client IDs for each IdP.
   * @returns A promise that resolves when initialization is complete.
   */
  async initialize(): Promise<void> {
    const options = await post('/federation/options', {
      urls: this.urls,
    });

    for (const option of options.idps) {
      if (!option.configURL || !option.clientId) {
        throw new Error('configURL or client ID is not declared.');
      }
      const url = new URL(option.configURL);
      const idp: {
        origin: string;
        configURL: string;
        clientId: string;
        params?: Record<string, unknown>;
      } = {
        origin: url.origin,
        configURL: option.configURL,
        clientId: option.clientId,
      };
      if (
        option.params &&
        typeof option.params === 'object' &&
        !Array.isArray(option.params)
      ) {
        idp.params = option.params;
      }
      this.idps.push(idp);
    }
  }

  /**
   * Performs the FedCM sign-in flow.
   * @param options Configuration options for the sign-in request.
   * @returns A promise that resolves to the verified user object or undefined.
   */
  async signIn(
    options: FedCmOptions = {}
    // @ts-ignore
  ): Promise<IdentityCredential | undefined> {
    let {
      mode,
      loginHint,
      context,
      nonce,
      fields,
      mediation,
      params = {},
    } = options;
    if (!nonce) {
      nonce = (<HTMLMetaElement>$('meta[name="nonce"]'))?.content;
    }
    if (!nonce) {
      throw new Error('nonce is not declared.');
    }

    const providers = [];
    for (const idp of this.idps) {
      providers.push({
        configURL: idp.configURL,
        clientId: idp.clientId,
        loginHint,
        fields,
        params: {...idp.params, nonce, ...params},
      });
    }

    const cred = await navigator.credentials.get({
      // @ts-ignore
      identity: {providers, mode, context},
      mediation,
    });

    /**
     * IdentityCredential {
     *   configURL: string,
     *   id: string,
     *   isAutoSelected: boolean,
     *   token: string,
     *   type: 'identity'
     * }
     */
    return this.verifyIdToken(cred);
  }

  /**
   * Performs the FedCM delegation flow (Verifiable Credentials / SD-JWT).
   * @param options Configuration options for the delegation request.
   * @returns A promise that resolves to the verified token or undefined.
   */
  async delegate(options: FedCmOptions = {}): Promise<User | undefined> {
    let {nonce, fields, mediation, params = {}} = options;
    if (!nonce) {
      nonce = (<HTMLMetaElement>$('meta[name="nonce"]'))?.content;
    }
    if (!nonce) {
      throw new Error('nonce is not declared.');
    }

    const providers = [];
    for (let idp of this.idps) {
      providers.push({
        format: 'vc+sd-jwt',
        configURL: idp.configURL,
        clientId: idp.clientId,
        fields,
        params: {nonce, ...params},
      });
    }

    const cred = await navigator.credentials.get({
      // @ts-ignore
      identity: {providers},
      mediation,
    });

    return await this.verifySdJwt(cred);
  }

  async iframe(options: FedCmOptions = {}): Promise<void> {
    return new Promise((resolve, reject) => {
      let {nonce} = options;
      // TODO: Does `nonce` detection need to be here? Can this be moved to `initialize()`?
      if (!nonce) {
        nonce = (<HTMLMetaElement>$('meta[name="nonce"]'))?.content;
      }
      if (!nonce) {
        reject(new Error('nonce is not declared.'));
        return;
      }

      const provider = this.idps[0];
      if (!provider) {
        reject(new Error('IdP not specified.'));
        return;
      }
      const origin = new URL(provider.origin).origin;

      const messageListener = async (event: MessageEvent) => {
        if (event.origin === origin) {
          event.stopPropagation();
          try {
            const result = await post('/federation/verifyIdToken', {
              token: event.data.token,
              url: provider.origin,
            });
            if (result) {
              window.removeEventListener('message', messageListener);
              resolve();
            } else {
              window.removeEventListener('message', messageListener);
              reject(new Error('Token verification failed.'));
            }
          } catch (exception: any) {
            window.removeEventListener('message', messageListener);
            reject(new Error(exception.error));
          }
        }
      };
      window.addEventListener('message', messageListener);
    });
  }

  /**
   * Verifies the ID token with the backend and saves the federation status.
   * @param cred The IdentityCredential returned by navigator.credentials.get.
   * @returns The verified user object.
   */
  // @ts-ignore
  private async verifyIdToken(cred: IdentityCredential): Promise<User> {
    const idp = this.idps.find(idp => {
      // @ts-ignore
      return idp.configURL === cred?.configURL;
    });

    if (!idp) {
      throw new Error('No verified IdP found.');
    }

    let user;
    try {
      // TODO: Make sure the response is User type
      user = await post('/federation/verifyIdToken', {
        token: cred.token,
        url: idp.origin,
      });
    } catch (e: any) {
      throw new Error('Identity verification failed.');
    }
    return user;
  }

  /**
   * Verifies the SD-JWT with the backend.
   * @param cred The IdentityCredential returned by navigator.credentials.get.
   * @returns The verified user object or token.
   */
  // @ts-ignore
  private async verifySdJwt(cred: IdentityCredential): Promise<User> {
    const idp = this.idps.find(idp => {
      // @ts-ignore
      return idp.configURL === cred?.configURL;
    });

    if (!idp) {
      throw new Error('No verified IdP found.');
    }

    // TODO: Create an endpoint that verifies SD JWT
    const user = await post('/federation/verifySdJwt', {
      token: cred.token,
      url: idp.origin,
    });
    return user;
  }
  /**
   * Signs out the user by preventing silent access.
   */
  async signOut() {
    if (navigator.credentials && navigator.credentials.preventSilentAccess) {
      await navigator.credentials.preventSilentAccess();
    }
  }

  // TODO: We must support multiple idp
  // async disconnect(accountId: string) {
  //   try {
  //     // @ts-ignore
  //     return await IdentityCredential.disconnect({
  //       configURL: this.configURL,
  //       clientId: this.clientId,
  //       accountHint: accountId
  //     });
  //   } catch (e) {
  //     throw new Error('Failed disconnecting.');
  //   }
  // }
}
