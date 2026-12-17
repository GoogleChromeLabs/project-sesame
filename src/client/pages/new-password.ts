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
  completeSignIn,
  postForm,
  toast,
} from '~project-sesame/client/helpers/index';

postForm(
  async () => {
    await completeSignIn('/home');
  },
  (error: Error) => {
    toast(error.message);
  },
  (form: FormData) => {
    const password = ((form.get('password') as string) || '').normalize('NFC');
    if (!password) {
      return 'Please enter a password.';
    }
    if (password.length > 128) {
      return 'Password must be 128 characters or fewer.';
    }
    return undefined;
  }
);
