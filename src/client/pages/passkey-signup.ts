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
  loading,
  redirect,
  completeSignIn,
  postForm,
  toast,
} from '~project-sesame/client/helpers/index';
import {
  capabilities,
  registerCredential,
} from '~project-sesame/client/helpers/publickey';

postForm(
  async () => {
    // Are UVPAA and conditional UI available on this browser?
    if (
      capabilities?.userVerifyingPlatformAuthenticator &&
      capabilities?.conditionalGet
    ) {
      return registerCredential()
        .then(async () => {
          await completeSignIn('/home');
        })
        .catch((error: unknown) => {
          // Stop the loading UI
          loading.stop();
          const err = error as
            | {name?: string; message?: string; error?: string}
            | null
            | undefined;
          // 'InvalidStateError' indicates a passkey already exists on the device.
          if (err?.name === 'InvalidStateError') {
            toast('A passkey already exists for this device.');
            // `NotAllowedError` indicates the user canceled the operation.
          } else if (err?.name === 'NotAllowedError') {
            return;
            // Show other errors in a toast.
          } else {
            toast(err?.message || err?.error || 'Failed to create a passkey.');
            console.error(error);
          }
        });
    } else {
      loading.stop();
      await redirect('/new-password');
    }
  },
  (error: Error) => {
    loading.stop();
    toast(error.message);
    console.error(error);
  },
  (form: FormData) => {
    const username = (form.get('username') as string) || '';
    if (!username.trim()) {
      return 'Please enter a username.';
    }
    return undefined;
  }
);
