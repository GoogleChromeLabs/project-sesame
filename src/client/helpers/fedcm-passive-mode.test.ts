/*
 * @license
 * Copyright 2026 Google Inc. All rights reserved.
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

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  signIn: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('~project-sesame/client/layout', () => ({}));
vi.mock('~project-sesame/client/helpers/index', () => ({
  $: vi.fn(() => ({classList: {add: vi.fn()}})),
  postForm: vi.fn(),
  redirect: vi.fn(),
  toast: mocks.toast,
}));
vi.mock('~project-sesame/client/helpers/federated', () => ({
  getIdpUrls: vi.fn().mockResolvedValue(['https://idp.example.com']),
}));
vi.mock('~project-sesame/client/helpers/identity', () => ({
  SesameIdP: class {
    initialize = vi.fn().mockResolvedValue(undefined);
    signIn = mocks.signIn;
  },
}));

describe('passive FedCM prompt', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubGlobal('window', {IdentityCredential: class {}});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(['AbortError', 'NotAllowedError'])(
    'does not toast when the prompt rejects with %s',
    async name => {
      mocks.signIn.mockRejectedValueOnce(new DOMException('Dismissed.', name));

      await import('../pages/fedcm-passive-mode.js');

      expect(mocks.toast).not.toHaveBeenCalled();
    }
  );

  it('toasts an unexpected sign-in error', async () => {
    mocks.signIn.mockRejectedValueOnce(new Error('Verification failed.'));

    await import('../pages/fedcm-passive-mode.js');

    expect(mocks.toast).toHaveBeenCalledWith('Verification failed.');
  });
});
