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

import {LinearProgress} from 'mdui/components/linear-progress';
import {ButtonIcon} from 'mdui/components/button-icon';
import {TextField} from 'mdui/components/text-field';
import {NavigationDrawer} from 'mdui/components/navigation-drawer';
import {marked} from 'marked';

export const $: any = document.querySelector.bind(document);

/**
 * Safely redirects the user to a new path within the same origin.
 *
 * If the provided path is an absolute URL to a different origin, or an
 * invalid path, it logs a warning/error and redirects to the root path ('/')
 * as a security measure to prevent open redirect vulnerabilities.
 *
 * @param path The destination path or URL. If relative, it's resolved against
 *             the current origin. If absolute, its origin must match the
 *             current location's origin. Defaults to an empty string, which
 *             results in no action.
 */
export const redirect = async (
  path: string,
  timeout?: number
): Promise<void> => {
  return new Promise((resolve, reject) => {
    if (path === '') {
      // By returning here, you prevent the rest of the function from running.
      return reject(new Error('Redirect path cannot be empty.'));
    }

    try {
      // Resolve the path against the current location's origin.
      // This handles:
      // 1. Absolute URLs: new URL("https://example.com/path") -> origin is "https://example.com"
      // 2. Relative paths: new URL("/path", "https://current.com") -> origin is "https://current.com"
      // 3. Protocol-relative URLs: new URL("//other.com/path", "https://current.com") -> origin is "https://other.com" (will be caught)
      const targetUrl = new URL(path, location.origin);

      // Check if the origin of the target URL is the same as the current location's origin.
      if (targetUrl.origin === location.origin) {
        if (timeout && timeout > 0) {
          setTimeout(() => {
            location.href = targetUrl.toString();
            return resolve();
          }, timeout);
        } else {
          location.href = targetUrl.toString();
          return resolve();
        }
      } else {
        // The path is an external URL or a protocol-relative URL to a different domain.
        console.warn(
          `Attempted to redirect to an external URL: ${path}. Redirecting to '/' instead.`
        );
        location.href = '/'; // Default safe redirect
        return resolve();
      }
    } catch (error) {
      // This might happen if 'path' is not a valid URL or path segment.
      console.error(
        `Invalid path for redirect: ${path}. Error: ${error}. Redirecting to '/' instead.`
      );
      location.href = '/'; // Default safe redirect
      return reject();
    }
  });
};

const FEDCM_POPUP_CLOSE_REDIRECT_DELAY_MS = 300;

/**
 * Updates the browser's FedCM Login Status and closes the FedCM login popup
 * when running as an Identity Provider (IdP).
 *
 * Awaits `navigator.login.setStatus('logged-in')` before invoking
 * `IdentityProvider.close()` so both messages are ordered on Chromium's
 * `FederatedRequestService` channel and the browser has recorded the
 * `logged-in` transition prior to closing the popup. Outside a FedCM popup,
 * `IdentityProvider.close()` is a no-op.
 *
 * @returns `true` if `IdentityProvider.close()` was invoked; `false` otherwise.
 */
export async function closeFedCmPopup(): Promise<boolean> {
  if (document.documentElement?.dataset?.isIdp !== 'true') {
    return false;
  }

  const nav = navigator as Navigator & {
    login?: {
      setStatus?: (status: 'logged-in' | 'logged-out') => Promise<void>;
    };
  };
  if (typeof nav.login?.setStatus === 'function') {
    try {
      await nav.login.setStatus('logged-in');
    } catch (error) {
      console.error('Failed to update FedCM login status:', error);
    }
  }

  const idp = (window as Window & {IdentityProvider?: {close?: () => void}})
    .IdentityProvider;
  if (typeof idp?.close === 'function') {
    try {
      idp.close();
      return true;
    } catch (error) {
      console.error('Failed to close FedCM popup:', error);
    }
  }

  return false;
}

/**
 * Completes a sign-in or sign-up flow by closing any active FedCM IdP login
 * popup and navigating to the destination path.
 *
 * When `IdentityProvider.close()` is invoked on an IdP page, the fallback
 * redirect is briefly deferred so `location.href` navigation does not race
 * against `CloseModalDialogView()` tearing down the popup window. In a regular
 * tab where `IdentityProvider.close()` is a no-op, navigation still proceeds.
 *
 * @param path - Destination path within the same origin (defaults to `'/home'`).
 */
export async function completeSignIn(path = '/home'): Promise<void> {
  const closed = await closeFedCmPopup();
  await redirect(
    path,
    closed ? FEDCM_POPUP_CLOSE_REDIRECT_DELAY_MS : undefined
  );
}

/**
 * Updates the href of a specified anchor element to include a redirect parameter ('r')
 * from the current page's URL.
 *
 * This function is useful for ensuring that alternative sign-in or navigation links
 * persist the original redirect destination if one was provided in the URL.
 *
 * It looks for an 'r' query parameter in the current `location.href`. If found,
 * and if an element matching the provided CSS `query` selector exists (and has an `href`),
 * the function will append or update the 'r' parameter on the element's `href`.
 *
 * Console messages are logged for debugging purposes, indicating success,
 * failure to update the href, or if the target element was not found.
 *
 * @param domQuery A CSS selector string used to find the target anchor element
 *              whose href needs to be updated.
 */
export const setRedirect = (domQuery?: string): string => {
  // Get redirect parameter 'r'
  const currentUrl = new URL(location.href);
  const r = currentUrl.searchParams.get('r');
  if (!r) {
    return '';
  }

  if (domQuery) {
    // Update the alternative sign-in link
    const alternativeLink = $(domQuery);

    if (alternativeLink) {
      try {
        // Construct the target URL, preserving existing params if any
        const targetUrl = new URL(alternativeLink.href, location.origin); // Use base URL for relative links
        targetUrl.searchParams.set('r', r); // Add or update the 'r' parameter
        alternativeLink.href = targetUrl.toString(); // Set the updated href
        console.log(
          `Updated alternative link href to: ${alternativeLink.href}`
        );
      } catch (error) {
        console.error(
          "Failed to update alternative sign-in link's href:",
          error
        );
        // Avoid breaking the page if URL parsing fails
      }
    } else {
      console.warn(
        'Could not find the alternative sign-in link element to update its href.'
      );
    }
  }

  try {
    return new URL(r, location.origin).pathname;
  } catch (error) {
    console.error("Failed to parse redirect parameter 'r':", error);
    return '';
  }
};

export function toast(text: string): void {
  $('#snackbar').innerText = text;
  $('#snackbar').open = true;
}

/** HTTP error with the message and fields expected by existing API callers. */
class ApiError extends Error {
  readonly error: string;
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.error = message;
    this.status = status;
  }
}

/** Converts a JSON error response into an Error with a usable message. */
function apiError(body: unknown, status: number): ApiError {
  const response =
    body !== null && typeof body === 'object'
      ? (body as {error?: unknown; message?: unknown})
      : {};
  const message =
    (typeof response.error === 'string' && response.error) ||
    (typeof response.message === 'string' && response.message) ||
    `Request failed (${status}).`;
  return new ApiError(message, status);
}

/**
 * Sends a GET request with query. Throws when the response is not 200.
 * @param path The endpoint path.
 * @param payload The payload JSON object.
 * @returns
 */
export async function get(
  path: string,
  payload: Record<string, any> = {}
): Promise<any> {
  const headers: {[key: string]: string} = {
    'X-Requested-With': 'XMLHttpRequest',
  };

  const url = new URL(path, location.origin);

  for (const key in payload) {
    if (payload.hasOwnProperty(key)) {
      const encodedKey = encodeURIComponent(key);
      const encodedValue = encodeURIComponent(payload[key]);

      url.searchParams.append(encodedKey, encodedValue);
    }
  }

  const res = await fetch(url.toString(), {
    credentials: 'same-origin',
    headers,
  });

  if (res.ok) {
    // Server authentication succeeded
    return res.json();
  } else {
    // Server authentication failed
    throw apiError(await res.json(), res.status);
  }
}

/**
 * Sends a POST request with payload. Throws when the response is not 200.
 * @param path The endpoint path.
 * @param payload The payload JSON object.
 * @returns
 */
export async function post(
  path: string,
  payload: string | object | FormData = ''
): Promise<any> {
  const headers: {[key: string]: string} = {
    'X-Requested-With': 'XMLHttpRequest',
  };

  if (payload && !(payload instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(payload);
  }

  const res = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: payload,
  });

  if (res.ok) {
    // Server authentication succeeded
    return res.json();
  } else {
    // Server authentication failed
    throw apiError(await res.json(), res.status);
  }
}

let usageContent: string | undefined;
let developContent: string | undefined;
let usageHtml: string | undefined;
let developHtml: string | undefined;

/**
 * Dialog controller
 */
export class SesameDialog {
  dialog: HTMLDialogElement;
  currentMode: 'usage' | 'develop' | null = null;

  constructor() {
    this.dialog = $('#dialog') as HTMLDialogElement;

    // Close on overlay click (fallback for browsers without closedby support)
    // @ts-ignore
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      this.dialog.addEventListener('click', event => {
        if (event.target !== this.dialog) return;

        const rect = this.dialog.getBoundingClientRect();
        const isDialogContent =
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width;

        if (isDialogContent) return;

        this.close();
      });
    }

    // Close button event listener
    const closeBtn = $('#dialog-close-btn');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        this.close();
      });
    }

    const footerCloseBtn = $('#dialog-footer-close-btn');
    if (footerCloseBtn) {
      footerCloseBtn.addEventListener('click', () => {
        this.close();
      });
    }

    // Toggle help button event listener
    const toggleBtn = $('#dialog-toggle-help-btn');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', () => {
        if (this.currentMode === 'usage') {
          this.setHelpMode('develop');
        } else if (this.currentMode === 'develop') {
          this.setHelpMode('usage');
        }
      });
    }
  }

  set(headline: string, description = ''): void {
    const headlineElement = $('#dialog-headline');
    if (headlineElement) headlineElement.innerText = headline;

    const descriptionElement = $('#dialog-content');
    if (descriptionElement) {
      descriptionElement.innerHTML = description;
      descriptionElement.scrollTop = 0;
    }
  }

  async setHelpMode(mode: 'usage' | 'develop'): Promise<void> {
    this.currentMode = mode;

    const titleIcon = $('#dialog-title-icon') as any;
    const toggleBtn = $('#dialog-toggle-help-btn') as any;

    if (mode === 'usage') {
      if (titleIcon) titleIcon.name = 'help_center--outlined';
      if (toggleBtn) {
        toggleBtn.icon = 'integration_instructions--outlined';
        toggleBtn.title = 'Switch to development help';
        toggleBtn.innerText = 'How do I integrate?';
      }
      if (!usageHtml && usageContent) {
        usageHtml = await marked.parse(usageContent);
      }
      this.set("What's this page?", usageHtml || '');
    } else if (mode === 'develop') {
      if (titleIcon) titleIcon.name = 'integration_instructions--outlined';
      if (toggleBtn) {
        toggleBtn.icon = 'help_center--outlined';
        toggleBtn.title = 'Switch to usage help';
        toggleBtn.innerText = "What's this page?";
      }
      if (!developHtml && developContent) {
        developHtml = await marked.parse(developContent);
      }
      this.set('How do I integrate?', developHtml || '');
    }
  }

  show(): void {
    this.dialog.showModal();
    const descriptionElement = $('#dialog-content');
    if (descriptionElement) {
      descriptionElement.scrollTop = 0;
    }
  }

  close(): void {
    this.dialog.close();
  }
}

export const dialog = new SesameDialog();

/**
 * Indicate loading status using a material progress web component.
 */
export class Loading {
  progress: LinearProgress;

  constructor() {
    this.progress = $('#progress');
  }

  start() {
    if (!this.progress) return;
    delete this.progress.value;
    const inputs = document.querySelectorAll('mdui-text-field, input');
    if (inputs) {
      inputs.forEach(input => ((<any>input).disabled = true));
    }
  }

  stop() {
    if (!this.progress) return;
    this.progress.value = 0;
    const inputs = document.querySelectorAll('mdui-text-field, input');
    if (inputs) {
      inputs.forEach(input => ((<any>input).disabled = false));
    }
  }
}

export const loading = new Loading();

/**
 * Submits the form via Ajax, supporting optional client-side validation
 * and Credential Management API PasswordCredential storage.
 *
 * @param callback Success callback.
 * @param errorCallback Error callback receiving an Error instance.
 * @param validate Optional client-side validator returning an error message string or false to stop submission.
 */
export function postForm(
  callback: Function,
  errorCallback: Function,
  validate?: (
    form: FormData,
    formElement: HTMLFormElement
  ) => string | boolean | void
): void {
  const form = $('#form');
  // When the form is submitted, proceed to the password form.
  form.addEventListener('submit', async (s: SubmitEvent) => {
    s.preventDefault();
    const formElement = <HTMLFormElement>s.target;

    // Trigger native browser constraint validation if available
    if (formElement.reportValidity && !formElement.reportValidity()) {
      return;
    }

    const form = new FormData(formElement);

    // Run client-side local validation if provided
    if (validate) {
      const validationError = validate(form, formElement);
      if (typeof validationError === 'string') {
        errorCallback(new Error(validationError));
        return;
      }
      if (validationError === false) {
        return;
      }
    }

    const cred = {} as {[key: string]: FormDataEntryValue};
    form.forEach((v, k) => (cred[k] = v));
    loading.start();

    try {
      const results = await post(formElement.action, cred);

      // If `PasswordCredential` is supported, store it to the password manager.
      // @ts-ignore
      if (window.PasswordCredential) {
        // @ts-ignore
        const id = form.get('username');
        const password = form.get('password') || form.get('password1');
        // Save only if `id` and `password` combination is being submitted.
        if (id && password) {
          const cred = await navigator.credentials.create({
            // @ts-ignore
            password: {id, password},
          });
          if (cred) {
            await navigator.credentials.store(cred);
            console.log('PasswordCredential stored');
          }
        }
      }

      callback(results);
    } catch (e: any) {
      loading.stop();
      console.error(e.error);
      errorCallback(new Error(e.error));
    }
  });
}

function togglePasswordVisibility(e: MouseEvent) {
  e.preventDefault();
  if (
    e.target instanceof ButtonIcon &&
    e.target.parentNode instanceof TextField
  ) {
    // Toggle password visibility when visibility icon is clicked.
    e.target.parentNode.type = e.target.selected ? 'text' : 'password';
  }
}

async function signOut(e: MouseEvent) {
  e.preventDefault();

  // Prevent auto-sign-in the next time the user comes back.
  await navigator.credentials.preventSilentAccess();

  // Sign out.
  await redirect('/signout');
}

async function goBack(e: MouseEvent) {
  e.preventDefault();

  const entrance =
    document.documentElement?.dataset?.entrance || '/passkey-form-autofill';
  const r = setRedirect();
  const target = r ? `${entrance}?r=${encodeURIComponent(r)}` : entrance;
  await redirect(target);
}

function changeLayout(e: MediaQueryListEvent | MediaQueryList) {
  const drawer = $('mdui-navigation-drawer');
  const bar = $('mdui-top-app-bar');

  if (drawer && bar) {
    if (e.matches) {
      // Mobile display
      bar.style.display = 'flex';
      drawer.open = false;
    } else {
      // Desktop display
      bar.style.display = 'none';
      drawer.open = true;
    }
  }
}

// Initialization
document.addEventListener('DOMContentLoaded', async () => {
  const drawer: NavigationDrawer | null = $('mdui-navigation-drawer');
  if (drawer) {
    // Menu button. Listen when it's found.
    $('#menu-button')?.addEventListener(
      'click',
      () => (drawer.open = !drawer.open)
    );
  }

  // Sign-out button. Listen when it's found.
  $('#signout')?.addEventListener('click', signOut);

  // Back button. Listen when it's found.
  $('#back')?.addEventListener('click', goBack);

  // View password toggle button. Listen when it's found.
  const toggles = document.querySelectorAll<ButtonIcon>('.password-toggle');
  if (toggles.length > 0) {
    toggles.forEach((toggle: ButtonIcon) =>
      toggle.addEventListener('click', togglePasswordVisibility)
    );
  }

  const mediaQuery = window.matchMedia('(max-width: 768px)');
  mediaQuery?.addEventListener('change', changeLayout);

  // Load markdown contents to the dialog
  const usageHelpBtn = $('#usage-help');
  const developHelpBtn = $('#develop-help');
  const helpOnPageLoad = $('#help-on-page-load');
  usageContent = $('#usage-help-content')?.textContent?.trim();
  developContent = $('#develop-help-content')?.textContent?.trim();

  if (helpOnPageLoad) {
    helpOnPageLoad.addEventListener('change', () => {
      localStorage.setItem(
        'helpOnPageLoad',
        helpOnPageLoad.checked ? 'true' : 'false'
      );
    });

    const isHelpOnPageLoad = localStorage.getItem('helpOnPageLoad');
    // If not explicitly set in localStorage, fall back to data-default (e.g. false for IdP)
    const defaultEnabled = helpOnPageLoad.dataset.default !== 'false';
    if (
      isHelpOnPageLoad === 'true' ||
      (isHelpOnPageLoad === null && defaultEnabled)
    ) {
      helpOnPageLoad.checked = true;
    } else {
      helpOnPageLoad.checked = false;
    }
  }

  async function displayUsageHelp() {
    await dialog.setHelpMode('usage');
    dialog.show();
  }

  if (usageHelpBtn && usageContent) {
    usageHelpBtn.addEventListener('click', displayUsageHelp);
    if (helpOnPageLoad?.checked) {
      displayUsageHelp();
    }
  }

  if (developHelpBtn && developContent) {
    developHelpBtn.addEventListener('click', async () => {
      await dialog.setHelpMode('develop');
      dialog.show();
    });
  }

  // Initialize
  if (mediaQuery) {
    changeLayout(mediaQuery);
  }
});
