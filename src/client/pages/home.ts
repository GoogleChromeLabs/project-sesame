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

import {html, render} from 'lit';
import {
  $,
  post,
  loading,
  toast,
  closeFedCmPopup,
} from '~project-sesame/client/helpers/index';
import '~project-sesame/client/layout';

/**
 * Change and update the user's display name.
 */
export async function changeDisplayName(e: {
  target: HTMLButtonElement;
}): Promise<void> {
  const newName = prompt(
    'Enter a new display name',
    e.target.dataset.displayName
  );
  if (newName?.length) {
    loading.start();
    try {
      const user = await post('/auth/updateDisplayName', {newName});
      if (
        window.PublicKeyCredential &&
        'signalCurrentUserDetails' in PublicKeyCredential &&
        user.rpId &&
        user.passkeyUserId
      ) {
        try {
          await PublicKeyCredential.signalCurrentUserDetails({
            rpId: user.rpId,
            userId: user.passkeyUserId,
            name: user.username,
            displayName: user.displayName,
          });
          console.info(
            'Updated user details have been signaled to the password manager.'
          );
        } catch (e: any) {
          console.error(e.message);
        }
      }
      await renderDisplayName();
    } catch (error: any) {
      console.error(error);
      toast(error?.message || error?.error || 'Failed to update display name.');
    } finally {
      loading.stop();
    }
  }
}

/**
 * Render the user's display name.
 */
async function renderDisplayName(): Promise<void> {
  const res = await post('/auth/userinfo');
  render(
    html`
      <img class="profile-image" src="${res.picture}" width="80" height="80" />
      <h2>Hi, ${res.displayName}</h2>
      <div class="display-name">
        <span>${res.username}</span>
        <mdui-button-icon
          slot="end"
          data-display-name="${res.displayName || res.username}"
          @click="${changeDisplayName}"
          title="Edit your display name"
        >
          <mdui-icon name="edit--outlined"></mdui-icon>
        </mdui-button-icon>
      </div>
    `,
    $('#userinfo')
  );
}

// If a FedCM login popup landed on `/home` (for example, after an
// already-signed-in redirect), sync login status and close the popup.
// Outside a FedCM popup this is a no-op.
void closeFedCmPopup();

loading.start();
renderDisplayName();
loading.stop();
