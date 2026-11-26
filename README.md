# Swarm Google Calendar Sync

If you use Foursquare/Swarm check-ins to help you remember all the places you've been, you probably already know how limited the in-app search experience and timeline are. This free Apps Script pulls your check-ins into your own Google Calendar so you can see and search your check-in history alongside any other calendar in your account.

## Give the following prompt to your agent to help with setup

> Follow README.md and AGENTS.md from this repo to help me install this sync. Pause for private credentials, sign-in, consent, and my choice of destination and import start.

## First, authorize Swarm

1. Create a developer project in the [Foursquare Developer Console](https://foursquare.com/developers/). Use its OAuth client ID and secret for user authorization. Register `http://localhost:8765/callback` exactly as the redirect URL, including the port and path. If the form requests a project website URL, use your own valid website URL in that separate field.
2. Download or clone this repository, then run `python3 get_swarm_token.py` from its folder in an interactive terminal. Enter both credentials at the hidden prompts and authorize your Swarm account in the browser.
3. After checking history access, the helper saves `swarm-access-token.txt` beside itself with owner-only permissions. Copy the token locally. Move or remove an existing token file before reauthorizing.

## Then, configure Apps Script

1. Create a private standalone [Apps Script project](https://script.google.com/). Replace the editor's `Code.gs` with this repository's copy. In Project Settings, enable **Show appsscript.json manifest file in editor**, then replace the manifest with this repository's `appsscript.json`. Save and verify Calendar v3 appears under Services. For a standard Cloud project, enable the Calendar API there too.
2. Add these Script Properties in Project Settings. Keep editor access private because editors can read these properties.

| Property | Value |
| --- | --- |
| `FOURSQUARE_ACCESS_TOKEN` | Paste the contents of `swarm-access-token.txt` here without quotes or whitespace |
| `IMPORT_START` | An inclusive start with timezone and seconds, e.g. `2026-01-01T00:00:00-05:00` |
| `CALENDAR_ID` | Existing calendar ID from Calendar settings under **Integrate calendar**. Add the calendar to your list and verify owner or writer access. |
| `SYNC_TIMEZONE` | Optional schedule timezone, e.g. `America/New_York`. Defaults to `Europe/London`. |

For a dedicated private calendar, leave the destination unset and run `createPrivateCalendar`. Upgrades recognize the old destination property when `CALENDAR_ID` is absent. If changing calendars, stop the trigger and choose a cutover date. Changing only the calendar ID retains the old checkpoint, which can skip older visits. Use a fresh project to import into the new calendar from its own start date.

## Finally, preview, import, and schedule

1. Run `previewSync` from the function selector. Complete Google's consent for your project and account. It requests Calendar, external requests, and trigger permissions.
2. Check the destination and eligible count in the execution log. Preview checks up to five event IDs and may log personal locations. An absent ID can still have a deletion tombstone. Successful inserts confirm new entries.
3. Run `syncSwarm`. Inspect event time, title, privacy, and duration in Calendar. Run it again and verify zero new events for the same visits.
4. Run `installDailySync` for the 04:00-05:00 window in the selected timezone. Google chooses the minute and runs it independently of your computer. Reinstalling preserves the current trigger. Run `stopDailySync` as its owner before changing the schedule or to pause it.

## Good to know

- Each event starts at the recorded instant and lasts 30 minutes by default. Edit `EVENT_DURATION_MINUTES` at the top of `Code.gs` to change the duration for future inserts. Events are private, free on your schedule, and have reminders off.
- Visit IDs deduplicate within the destination. Venue IDs build title links. Existing imported events survive edits and deletions in Swarm. Calendar deletion tombstones can block reinsertion.
- Sync scans up to 5,000 records with a four-minute processing budget. It starts at `IMPORT_START`, then rereads seven days before the last successful run, bounded by that start. Offset paging can shift during concurrent history changes.
- Failed runs keep completed inserts and the previous checkpoint. Check **Executions**, resolve the error, and retry. Replace revoked credentials through local OAuth. Retries restart the same range and can hit the same limit again. If the range consistently exceeds the scan or time budget, choose a later start to skip earlier visits or use a separate backfill to retain them. For deliberate replay, stop the trigger, record the current settings, set the desired start, and remove `LAST_SUCCESS`.

## References

[Foursquare OAuth](https://docs.foursquare.com/developer/reference/personalization-apis-authentication) · [Swarm history](https://docs.foursquare.com/developer/reference/get-user-checkins) · [Calendar service](https://developers.google.com/apps-script/advanced/calendar) · [Calendar event insertion](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert) · [Apps Script triggers](https://developers.google.com/apps-script/guides/triggers/installable)
