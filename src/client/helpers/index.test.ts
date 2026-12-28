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

import {describe, it, expect, vi, beforeEach, afterEach} from 'vitest';

vi.mock('mdui/components/linear-progress', () => ({
  LinearProgress: class {},
}));
vi.mock('mdui/components/button-icon', () => ({
  ButtonIcon: class {},
}));
vi.mock('mdui/components/text-field', () => ({
  TextField: class {},
}));
vi.mock('mdui/components/navigation-drawer', () => ({
  NavigationDrawer: class {},
}));

describe('API errors', () => {
  beforeEach(() => {
    vi.resetModules();
    class MockDialog {
      get closedBy() {
        return 'any';
      }
    }
    vi.stubGlobal('HTMLDialogElement', MockDialog);
    vi.stubGlobal('document', {
      querySelector: vi.fn((selector: string) =>
        selector === '#dialog' ? new MockDialog() : null
      ),
      addEventListener: vi.fn(),
    });
    vi.stubGlobal('location', {origin: 'https://rp.localhost'});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ['GET', 404, 'Account not found.'],
    ['POST', 403, 'Access denied.'],
  ])(
    'throws an Error with the server message for %s',
    async (method, status, message) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: false,
          status,
          json: vi.fn().mockResolvedValue({error: message}),
        })
      );
      const {get, post} = await import('./index.js');
      const error = await (
        method === 'GET' ? get('/auth') : post('/auth')
      ).catch(error => error);

      expect(error).toBeInstanceOf(Error);
      expect(error).toMatchObject({message, error: message, status});
    }
  );
});

describe('postForm', () => {
  const mockCreate = vi.fn();
  const mockStore = vi.fn();
  const mockFetch = vi.fn();
  let mockFormElement: {
    action: string;
    addEventListener: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();

    mockFormElement = {
      action: 'https://rp.localhost/auth/username-password',
      addEventListener: vi.fn(),
    };

    class MockHTMLDialogElement {}
    Object.defineProperty(MockHTMLDialogElement.prototype, 'closedBy', {
      value: 'any',
      configurable: true,
    });
    vi.stubGlobal('HTMLDialogElement', MockHTMLDialogElement);

    vi.stubGlobal('document', {
      querySelector: vi.fn((selector: string) => {
        if (selector === '#form') {
          return mockFormElement;
        }
        if (selector === '#dialog') {
          return new MockHTMLDialogElement();
        }
        return null;
      }),
      querySelectorAll: vi.fn(() => []),
      addEventListener: vi.fn(),
    });

    vi.stubGlobal('window', {
      PasswordCredential: class {},
    });

    vi.stubGlobal('navigator', {
      credentials: {
        create: mockCreate,
        store: mockStore,
      },
    });

    vi.stubGlobal('fetch', mockFetch);

    class MockFormData {
      private entries: Map<string, string>;
      constructor(target: {entries?: Record<string, string>}) {
        this.entries = new Map(Object.entries(target?.entries || {}));
      }
      forEach(cb: (value: string, key: string) => void) {
        this.entries.forEach((v, k) => cb(v, k));
      }
      get(key: string): string | null {
        return this.entries.get(key) ?? null;
      }
    }
    vi.stubGlobal('FormData', MockFormData);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('creates and stores a PasswordCredential when username and password are submitted', async () => {
    const {postForm} = await import('./index.js');

    const callback = vi.fn();
    const errorCallback = vi.fn();
    postForm(callback, errorCallback);

    expect(mockFormElement.addEventListener).toHaveBeenCalledWith(
      'submit',
      expect.any(Function)
    );

    const submitHandler = mockFormElement.addEventListener.mock.calls[0][1];
    const mockCred = {id: 'alice', type: 'password'};
    mockCreate.mockResolvedValueOnce(mockCred);
    mockStore.mockResolvedValueOnce(mockCred);
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce({status: 'ok'}),
    });

    await submitHandler({
      preventDefault: vi.fn(),
      target: {
        action: '/auth/username-password',
        entries: {username: 'alice', password: 'secret-password'},
      },
    });

    expect(mockCreate).toHaveBeenCalledWith({
      password: {id: 'alice', password: 'secret-password'},
    });
    expect(mockStore).toHaveBeenCalledWith(mockCred);
    expect(callback).toHaveBeenCalledWith({status: 'ok'});
    expect(errorCallback).not.toHaveBeenCalled();
  });

  it('does not call navigator.credentials.store when create returns null', async () => {
    const {postForm} = await import('./index.js');

    const callback = vi.fn();
    const errorCallback = vi.fn();
    postForm(callback, errorCallback);

    const submitHandler = mockFormElement.addEventListener.mock.calls[0][1];
    mockCreate.mockResolvedValueOnce(null);
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce({status: 'ok'}),
    });

    await submitHandler({
      preventDefault: vi.fn(),
      target: {
        action: '/auth/username-password',
        entries: {username: 'alice', password: 'secret-password'},
      },
    });

    expect(mockCreate).toHaveBeenCalledOnce();
    expect(mockStore).not.toHaveBeenCalled();
    expect(callback).toHaveBeenCalledWith({status: 'ok'});
  });

  it('skips PasswordCredential creation when password field is not present', async () => {
    const {postForm} = await import('./index.js');

    const callback = vi.fn();
    const errorCallback = vi.fn();
    postForm(callback, errorCallback);

    const submitHandler = mockFormElement.addEventListener.mock.calls[0][1];
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce({status: 'ok'}),
    });

    await submitHandler({
      preventDefault: vi.fn(),
      target: {
        action: '/auth/username',
        entries: {username: 'alice'},
      },
    });

    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockStore).not.toHaveBeenCalled();
    expect(callback).toHaveBeenCalledWith({status: 'ok'});
  });

  it('calls errorCallback and prevents submission when local validator returns an error string', async () => {
    const {postForm} = await import('./index.js');

    const callback = vi.fn();
    const errorCallback = vi.fn();
    const validate = vi.fn().mockReturnValue('Passwords do not match.');

    postForm(callback, errorCallback, validate);

    const submitHandler = mockFormElement.addEventListener.mock.calls[0][1];

    await submitHandler({
      preventDefault: vi.fn(),
      target: {
        action: '/auth/new-username-password',
        entries: {username: 'alice', password1: 'p1', password2: 'p2'},
      },
    });

    expect(validate).toHaveBeenCalled();
    expect(errorCallback).toHaveBeenCalledWith(
      new Error('Passwords do not match.')
    );
    expect(mockFetch).not.toHaveBeenCalled();
    expect(callback).not.toHaveBeenCalled();
  });

  it('navigates back to dataset.entrance preserving redirect param when #back is clicked', async () => {
    const mockBackButton = {
      addEventListener: vi.fn(),
    };
    let domContentLoadedHandler: (() => Promise<void>) | undefined;
    const mockLocation = {
      href: 'https://rp.localhost/password?r=%2Fsettings%2Fpasskeys',
      origin: 'https://rp.localhost',
    };

    vi.stubGlobal('location', mockLocation);
    vi.stubGlobal('window', {
      PasswordCredential: class {},
      matchMedia: vi.fn(() => ({matches: false, addEventListener: vi.fn()})),
    });
    vi.stubGlobal('document', {
      documentElement: {
        dataset: {entrance: '/fedcm-form-autofill'},
      },
      querySelector: vi.fn((selector: string) => {
        if (selector === '#back') {
          return mockBackButton;
        }
        if (selector === '#dialog') {
          return new HTMLDialogElement();
        }
        return null;
      }),
      querySelectorAll: vi.fn(() => []),
      addEventListener: vi.fn((event: string, cb: () => Promise<void>) => {
        if (event === 'DOMContentLoaded') {
          domContentLoadedHandler = cb;
        }
      }),
    });

    await import('./index.js');
    expect(domContentLoadedHandler).toBeDefined();
    await domContentLoadedHandler!();

    expect(mockBackButton.addEventListener).toHaveBeenCalledWith(
      'click',
      expect.any(Function)
    );
    const clickHandler = mockBackButton.addEventListener.mock.calls[0][1];
    await clickHandler({preventDefault: vi.fn()});

    expect(mockLocation.href).toBe(
      'https://rp.localhost/fedcm-form-autofill?r=%2Fsettings%2Fpasskeys'
    );
  });
});

describe('closeFedCmPopup and completeSignIn', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    vi.useFakeTimers();

    class MockHTMLDialogElement {}
    Object.defineProperty(MockHTMLDialogElement.prototype, 'closedBy', {
      value: 'any',
      configurable: true,
    });
    vi.stubGlobal('HTMLDialogElement', MockHTMLDialogElement);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function setupDom(options: {
    isIdp?: string;
    setStatus?: ReturnType<typeof vi.fn>;
    idpClose?: ReturnType<typeof vi.fn>;
  }) {
    const mockLocation = {
      href: 'https://idp.localhost/passkey-form-autofill',
      origin: 'https://idp.localhost',
    };
    vi.stubGlobal('location', mockLocation);
    vi.stubGlobal('document', {
      documentElement: {
        dataset: options.isIdp !== undefined ? {isIdp: options.isIdp} : {},
      },
      querySelector: vi.fn((selector: string) =>
        selector === '#dialog' ? new HTMLDialogElement() : null
      ),
      querySelectorAll: vi.fn(() => []),
      addEventListener: vi.fn(),
    });
    vi.stubGlobal('navigator', {
      ...(options.setStatus ? {login: {setStatus: options.setStatus}} : {}),
    });
    vi.stubGlobal('window', {
      ...(options.idpClose
        ? {IdentityProvider: {close: options.idpClose}}
        : {}),
    });
    return mockLocation;
  }

  it('awaits navigator.login.setStatus before calling IdentityProvider.close and defers redirect on IdP', async () => {
    const events: string[] = [];
    let resolveStatus!: () => void;
    const setStatus = vi.fn(
      () =>
        new Promise<void>(resolve => {
          events.push('setStatus:start');
          resolveStatus = () => {
            events.push('setStatus:done');
            resolve();
          };
        })
    );
    const idpClose = vi.fn(() => {
      events.push('IdentityProvider.close');
    });
    const mockLocation = setupDom({isIdp: 'true', setStatus, idpClose});

    const {completeSignIn} = await import('./index.js');
    const promise = completeSignIn('/home');

    expect(setStatus).toHaveBeenCalledWith('logged-in');
    expect(idpClose).not.toHaveBeenCalled();

    resolveStatus();
    await Promise.resolve();
    await Promise.resolve();

    expect(events).toEqual([
      'setStatus:start',
      'setStatus:done',
      'IdentityProvider.close',
    ]);
    // Redirect must be deferred so `location.href` does not race with `close()`.
    expect(mockLocation.href).toBe(
      'https://idp.localhost/passkey-form-autofill'
    );

    await vi.advanceTimersByTimeAsync(300);
    await promise;

    expect(mockLocation.href).toBe('https://idp.localhost/home');
  });

  it('still calls IdentityProvider.close if navigator.login.setStatus rejects', async () => {
    const consoleErrorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const setStatus = vi.fn().mockRejectedValueOnce(new Error('not supported'));
    const idpClose = vi.fn();
    setupDom({isIdp: 'true', setStatus, idpClose});

    const {closeFedCmPopup} = await import('./index.js');
    const closed = await closeFedCmPopup();

    expect(closed).toBe(true);
    expect(idpClose).toHaveBeenCalledOnce();
    consoleErrorSpy.mockRestore();
  });

  it('skips FedCM calls and redirects immediately on RP pages', async () => {
    const setStatus = vi.fn().mockResolvedValue(undefined);
    const idpClose = vi.fn();
    const mockLocation = setupDom({isIdp: 'false', setStatus, idpClose});

    const {completeSignIn} = await import('./index.js');
    await completeSignIn('/home');

    expect(setStatus).not.toHaveBeenCalled();
    expect(idpClose).not.toHaveBeenCalled();
    expect(mockLocation.href).toBe('https://idp.localhost/home');
  });

  it('redirects immediately on IdP when IdentityProvider.close is unavailable', async () => {
    const setStatus = vi.fn().mockResolvedValue(undefined);
    const mockLocation = setupDom({isIdp: 'true', setStatus});

    const {completeSignIn} = await import('./index.js');
    await completeSignIn('/home');

    expect(setStatus).toHaveBeenCalledWith('logged-in');
    expect(mockLocation.href).toBe('https://idp.localhost/home');
  });
});
