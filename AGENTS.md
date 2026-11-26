# Working on this repository

Run `node --test tests/sync.test.js` with Node.js 18 or later. Keep Apps Script V8 compatible and the token helper standard-library-only. Preserve the event ID derivation and checkpoint semantics for existing installs. Use synthetic check-ins and credentials in tests.

## Helping an owner install

Follow the README. Confirm the owner has requested live setup before editing account settings. Ask them to choose the Google account, destination calendar, explicit import start, and schedule timezone. Prefer a private standalone Apps Script project.

If browser controls are available, open the developer and Apps Script pages and assist with the nonsecret form fields. Hand control to the owner for sign-in, OAuth credentials, token copying, and consent. Have the owner run the Python helper in their own terminal and paste the token directly into Script Properties. Avoid inspecting secret fields or the token file. Keep credentials and private logs out of chat, screenshots, and Git.

Copy the code and manifest, then verify Calendar v3 is enabled. Preserve existing destination and checkpoint properties on upgrades. Create a dedicated calendar only if the owner selects that option. Run preview and have the owner confirm the displayed destination and eligible date range before importing. Run the repeat import check before installing the daily trigger. Report what was observed and leave scheduled execution pending until verified by the owner.

If browser control is unavailable, give the owner the corresponding manual steps and ask for sanitized outcomes. Describe local simulations as local tests. Avoid claiming account verification from them.
