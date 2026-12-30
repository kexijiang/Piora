# Browser modes

The **Settings > General > Use background browser** switch is **off by default**.
The selection is saved globally in `<agentDir>/piora/browser.json` and applies
to both the panel and subsequent agent `browser` tool calls. An open browser
panel updates after a successful save; reopening a panel loads the saved mode.

- **Off (`builtin`):** keep the current browser. On desktop this is Electron's
  embedded view with the existing `persist:piora-browser` partition. Web mode
  continues using the persistent Playwright browser and screenshot controls.
- **On (`background`):** use the original Playwright path, launching the installed
  Chrome/Edge with `headless: true`. No separate desktop window opens. The panel
  provides an interactive screenshot preview, and the agent uses the same
  background browser. No remote-debugging setup or connection prompt is needed.

## Desktop tabs and memory

Open **Manage tabs** at the right end of the tab strip to pin a page, put background pages to sleep by chat, close idle agent tabs or reopen pages recently closed in this chat. Other chats show counts only. Changing the chat's sign-in isolation, deleting the chat or closing the app clears its reopen list.

In **Settings > Browser > Tabs and memory**, the default live page target is 20 across the desktop. The tab strip has no global count limit. Eligible tabs sleep in least-recently-used order above the target or after five minutes of inactivity. Pinned pages, detected form edits, audio, sign-in handoffs and active operations can temporarily keep more pages live. Returning to a sleeping page reloads its URL in the original profile. Pin pages that depend on unsaved in-memory state. The app does not take a snapshot of the entire document.

The agent can open 20 tabs per chat by default, including sleeping tabs. Manually opened pages do not use that quota. Automatic cleanup preserves the final result and removes only eligible agent-created blanks, duplicates, and recognized search or redirect pages. The reopen list holds up to 50 entries in memory by default. Set its limit to zero to turn it off.

## Built-in browser menu

On Windows desktop, use the menu beside the address bar to find text, print the current page, adjust site zoom, preview a device size or copy a screenshot of the visible page. A device preview follows its tab when the panel is hidden or expanded. You can set a default for new tabs.

The address bar searches the built-in profile's history. Downloads shows active transfers and previous files across app restarts. Removing a download record leaves the file on disk. Browser settings also opens history, downloads, contacts, password management, profile import and data clearing.

For password import, choose a file exported by Chrome or Edge, unlock the Piora vault and confirm the sites to include. The session migration option accepts Piora's marked, encrypted session backup for the same Windows account. For other sources, sign into the website in Piora. Site data and cache currently support clearing all time. History, download records, contacts and timestamped site permissions also support shorter periods.

## Sign-in persistence

Background mode keeps the original `<agentDir>/piora/browser-profile` directory,
including its `piora-storage-state.json` snapshot. Existing original-Piora
sign-ins are reused. New sign-ins persist locally across restarts through the
persistent browser profile, with missing session cookies recovered from the
snapshot. Refreshed cookies, local storage and IndexedDB are not overwritten
by an older snapshot.

Using the installed Chrome/Edge executable does not by itself share everyday
Chrome's profile. Background mode and the desktop embedded browser have separate
sign-ins. Users can sign in through the background browser's panel when needed;
site expiration and revocation still apply. Switching modes does not delete
either profile or its tabs.

`PIORA_BROWSER_EXECUTABLE` can select an executable; otherwise the original
platform-specific Chrome/Edge discovery order is retained. This mode does not
attach to the user's visible Chrome instance or copy Chrome's profile databases.
Unknown or obsolete mode values fall back to the current built-in browser.

## Agent linkage

In the desktop app, built-in mode lets the current session's agent operate that
session's real right-side browser, including while the panel stays closed.
Background mode and the web app keep using the Playwright browser. Sign-ins
stored in the previous Playwright profile are not copied into the desktop
built-in browser. Sign in once in the right-side browser when a site asks for
it. Login, captcha, two-factor, payment, and account-security pages ask the
user to take over with `wait_for_user` instead of the agent typing secrets.

In either browser mode, you can ask the agent to upload a specific local file
to a website. Give it the file path and destination. The agent selects the
files through the site's upload control and follows the site's submission flow.

## Browser preview in chat

Piora shows one preview card per turn by default while the first-party browser
tool is active. You can turn off **Settings → Laboratory → Preview the browser in chat**.
Upgrades preserve saved choices and use the default if this setting is absent.
Select the thumbnail for a larger read-only view. Escape closes the preview
and leaves the task running. The selected browser step in the workflow can
show the same preview. Collapse the card to stop requesting images.
Turning the experiment off hides previews and preserves the selected browser
backend, existing sign-ins and the option to return a tab you already control.

In the desktop built-in browser, select **Take over** and wait for the manual
control indicator. The right panel opens the original tab. Use **Return to AI**
there or in the card. Piora skips browser actions queued before the handoff
and requires a fresh snapshot of that tab before allowing new actions.
Stopping the task ends the handoff. An unattended handoff stops browser
automation for that task after 15 minutes. Other tools can still run.
Web and background browser previews are read-only.

When the original tab is already visible, the card stops duplicating it.
Recognized sign-in, challenge, payment and protected credential pages suppress
previews. Other sensitive information may still appear on ordinary pages.
The card releases its temporary images on completion and keeps a text summary
with a link to the steps. Screenshots explicitly requested through the browser
tool remain ordinary tool results.

## Desktop sign-in handoff

In the built-in desktop browser, `wait_for_user` with `purpose: "login"` reveals the current session browser and waits silently. A fixed read-only probe checks visible login controls and newly visible signed-in controls (such as Log out or a user menu). Two stable observations are required. Navigation or a dismissed login dialog alone cannot resume the task. The probe never returns passwords, cookie values, storage or page text. After five minutes without a recognized signed-in state, a small inline hint offers manual continuation after checking the browser. Pages without recognizable signed-in controls remain waiting and may time out; real provider/SSO flows still require site-specific acceptance.

Stopping, cancellation, timeout and superseding waits invalidate pending checks. `purpose: "confirmation"` retains explicit completion for non-login handoffs. Background Playwright mode retains its unsupported-handoff response; this change does not expose an interactive headless window.
