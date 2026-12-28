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

import '~project-sesame/client/layout';
import {
  $,
  loading,
  redirect,
  postForm,
  toast,
  setRedirect,
} from '~project-sesame/client/helpers/index';
import {
  capabilities,
  authenticate,
} from '~project-sesame/client/helpers/publickey';
import {SesameIdP} from '~project-sesame/client/helpers/identity';
import {getIdpUrls} from '~project-sesame/client/helpers/federated';

const r = setRedirect();

postForm(
  async () => {
    await redirect(r ? `/password?r=${encodeURIComponent(r)}` : '/password');
  },
  (error: Error) => {
    toast(error.message);
  },
  (form: FormData) => {
    const username = (form.get('username') as string) || '';
    if (!username.trim()) {
      return 'Please enter a username.';
    }
    return undefined;
  }
);

async function passkey() {
  // Feature detection: check if WebAuthn and conditional UI are supported.
  if (capabilities?.conditionalGet) {
    try {
      // If a conditional UI is supported, invoke the conditional `authenticate()` immediately.
      const user = await authenticate({mediation: 'conditional'});
      if (user) {
        // When the user is signed in, redirect to the home page.
        $('#username').value = user.username;
        loading.start();
        await redirect(r || '/home');
      } else {
        throw new Error('User not found.');
      }
    } catch (error: any) {
      loading.stop();
      console.error(error);
      // A dismissed or aborted conditional prompt is expected.
      if (error.name !== 'NotAllowedError' && error.name !== 'AbortError') {
        toast(error.message);
      }
    }
  }
}

async function fedcm() {
  // Feature detection: check if WebAuthn and conditional UI are supported.
  // @ts-ignore
  if (window.IdentityCredential) {
    try {
      const idpURLs = await getIdpUrls();
      const idp = new SesameIdP(idpURLs);
      await idp.initialize();
      await idp.signIn({
        // @ts-ignore
        mediation: 'conditional',
      });
      await redirect(r || '/home');
    } catch (error: any) {
      loading.stop();
      console.error(error);
      // `NotAllowedError` indicates a user cancellation.
      if (
        error.name !== 'NotAllowedError' &&
        error.name !== 'AbortError' &&
        error.name !== 'NotSupportedError'
      ) {
        toast(error.message);
      }
    }
  }
}

passkey();
fedcm();

// Explicitly focus the username field to trigger the passkey picker.
// We use a small delay to ensure MDUI components have finished their initial focus management.
const focusField = () => {
  setTimeout(() => {
    const usernameField = $('#username');
    if (usernameField) {
      usernameField.focus();
    }
  }, 1000);
};

if (document.readyState === 'complete') {
  focusField();
} else {
  window.addEventListener('load', focusField, {once: true});
}
