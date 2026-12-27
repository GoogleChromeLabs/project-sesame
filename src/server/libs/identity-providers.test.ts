/*
 * @license
 * Copyright 2026 Google LLC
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
 * limitations under the License.
 */

import {afterEach, beforeEach, describe, it} from 'vitest';
import assert from 'node:assert';
import {
  extractGoogleIdToken,
  GOOGLE_IDP_ORIGIN,
  IdentityProvider,
  IdentityProviders,
} from './identity-providers.ts';

describe('IdentityProviders', () => {
  let originalIdps: IdentityProvider[];

  const sampleIdp: IdentityProvider = {
    name: 'Sample IdP',
    origin: 'https://idp.example.com',
    configURL: 'https://idp.example.com/fedcm/config.json',
    clientId: 'https://rp.example.com',
    secret: 'idp-secret-value',
  };

  beforeEach(() => {
    originalIdps = [...IdentityProviders.idps];
    IdentityProviders.idps = [sampleIdp];
  });

  afterEach(() => {
    IdentityProviders.idps = originalIdps;
  });

  it('finds a registered IdP by full HTTP(S) origin and returns a defensive clone', async () => {
    const found = await IdentityProviders.findByOrigin(
      'https://idp.example.com/fedcm/config.json'
    );
    assert.deepStrictEqual(found, sampleIdp);

    if (found) {
      found.secret = 'mutated';
    }
    const foundAgain = await IdentityProviders.findByOrigin(
      'https://idp.example.com'
    );
    assert.strictEqual(foundAgain?.secret, 'idp-secret-value');
  });

  it('returns undefined without throwing on malformed, non-HTTP(S), or non-string URLs', async () => {
    assert.strictEqual(
      await IdentityProviders.findByOrigin('http://idp.example.com'),
      undefined
    );
    assert.strictEqual(
      await IdentityProviders.findByOrigin('not-a-valid-url'),
      undefined
    );
    assert.strictEqual(await IdentityProviders.findByOrigin('null'), undefined);
    assert.strictEqual(await IdentityProviders.findByOrigin(''), undefined);
    assert.strictEqual(await IdentityProviders.findByOrigin(123), undefined);
  });

  describe('getClientOptions', () => {
    it('strips secret without adding params for non-Google IdPs', () => {
      const result = IdentityProviders.getClientOptions(
        sampleIdp,
        'https://rp.example.com'
      );
      assert.strictEqual(result.secret, '');
      assert.strictEqual(result.params, undefined);
      assert.strictEqual(sampleIdp.secret, 'idp-secret-value');
    });

    it('adds required Google OAuth FedCM params and dynamic ss_domain', () => {
      const googleIdp: IdentityProvider = {
        name: 'Google',
        origin: GOOGLE_IDP_ORIGIN,
        configURL: 'https://accounts.google.com/gsi/fedcm.json',
        clientId: 'google-client-id.apps.googleusercontent.com',
        secret: 'unused',
      };

      const result = IdentityProviders.getClientOptions(
        googleIdp,
        'https://rp.example.com'
      );
      assert.strictEqual(result.secret, '');
      assert.deepStrictEqual(result.params, {
        response_type: 'id_token',
        scope: 'openid email profile',
        ss_domain: 'https://rp.example.com',
      });
      assert.strictEqual(googleIdp.params, undefined);
    });

    it('preserves explicit config params while filling missing Google defaults', () => {
      const googleIdp: IdentityProvider = {
        name: 'Google',
        origin: GOOGLE_IDP_ORIGIN,
        configURL: 'https://accounts.google.com/gsi/fedcm.json',
        clientId: 'google-client-id.apps.googleusercontent.com',
        secret: 'unused',
        params: {
          response_type: 'id_token',
          scope: 'openid email',
        },
      };

      const result = IdentityProviders.getClientOptions(
        googleIdp,
        'https://rp.example.com'
      );
      assert.deepStrictEqual(result.params, {
        response_type: 'id_token',
        scope: 'openid email',
        ss_domain: 'https://rp.example.com',
      });
    });
  });

  describe('extractGoogleIdToken', () => {
    it('returns raw JWT strings unchanged', () => {
      assert.strictEqual(
        extractGoogleIdToken('header.payload.signature'),
        'header.payload.signature'
      );
    });

    it('extracts id_token from JSON-serialized OAuth FedCM responses', () => {
      const wrapped = JSON.stringify({
        id_token: 'header.payload.signature',
        expires_in: 3600,
      });
      assert.strictEqual(
        extractGoogleIdToken(wrapped),
        'header.payload.signature'
      );
    });

    it('extracts id_token from already-parsed plain JSON objects (W3C FedCM structured tokens)', () => {
      assert.strictEqual(
        extractGoogleIdToken({
          id_token: 'header.payload.signature',
          expires_in: 3600,
        }),
        'header.payload.signature'
      );
    });

    it('throws on malformed JSON, invalid types, or payloads without a valid id_token', () => {
      for (const invalid of [
        '',
        '   ',
        null,
        undefined,
        123,
        true,
        ['header.payload.signature'],
        '{malformed',
        JSON.stringify({error: 'access_denied'}),
        JSON.stringify({id_token: ''}),
        JSON.stringify({id_token: '   '}),
        JSON.stringify({id_token: 123}),
        '{"__proto__":{"id_token":"evil.jwt.token"}}',
        {},
        {error: 'access_denied'},
        {id_token: ''},
        {id_token: 123},
        Object.create({id_token: 'inherited.jwt.token'}),
      ]) {
        assert.throws(() => extractGoogleIdToken(invalid));
      }
    });
  });
});
