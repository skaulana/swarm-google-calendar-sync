/** Personal Swarm check-in sync. Configure credentials in Script Properties. */
const EVENT_DURATION_MINUTES = 30;
const PAGE_SIZE = 250;
const MAX_PAGES = 20;
const OVERLAP_MS = 7 * 86400000;

function createPrivateCalendar() {
  withLock_(() => {
    const properties = PropertiesService.getScriptProperties();
    if (calendarId_(properties) !== null) {
      throw new Error('A calendar is already configured. Run previewSync.');
    }
    parseTimestamp_(properties.getProperty('IMPORT_START'), 'IMPORT_START');
    const calendar = CalendarApp.createCalendar('Swarm check-ins', {
      timeZone: scheduleTimezone_(properties),
      description: 'Personal Swarm check-in log.',
    });
    properties.setProperty('CALENDAR_ID', calendar.getId());
    console.log('Created private calendar Swarm check-ins (' + calendar.getId() + '). Run previewSync.');
  });
}

function calendarId_(properties) {
  const id = properties.getProperty('CALENDAR_ID');
  // Compatibility with installations created before CALENDAR_ID was introduced.
  return id === null ? properties.getProperty('PILOT_CALENDAR_ID') : id;
}

function parseTimestamp_(value, name) {
  const parts = typeof value === 'string' &&
    /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  const timestamp = parts ? Date.parse(value) : NaN;
  if (!Number.isFinite(timestamp) ||
      new Date(parts[0].slice(0, 10) + 'T00:00:00Z').toISOString().slice(0, 10) !== parts[0].slice(0, 10)) {
    throw new Error(name + ' must be a valid ISO timestamp with seconds and an explicit timezone.');
  }
  return timestamp;
}

function withLock_(work) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) throw new Error('Another sync operation is running. Retry later.');
  try {
    return work();
  } finally {
    lock.releaseLock();
  }
}

function previewSync() {
  runSync_(true);
}

function syncSwarm() {
  runSync_(false);
}

function runSync_(preview) {
  withLock_(() => {
    const runStarted = Date.now();
    const properties = PropertiesService.getScriptProperties();
    const token = properties.getProperty('FOURSQUARE_ACCESS_TOKEN');
    const calendarId = calendarId_(properties);
    if (!token || !calendarId) throw new Error('Set FOURSQUARE_ACCESS_TOKEN and configure a calendar.');
    const importStart = parseTimestamp_(properties.getProperty('IMPORT_START'), 'IMPORT_START');
    const lastSuccessText = properties.getProperty('LAST_SUCCESS');
    const lastSuccess = lastSuccessText === null ? importStart : parseTimestamp_(lastSuccessText, 'LAST_SUCCESS');
    if (lastSuccessText !== null && lastSuccess > runStarted) throw new Error('LAST_SUCCESS is in the future.');
    const cutoff = Math.max(importStart, lastSuccess - OVERLAP_MS);

    let calendar;
    try {
      calendar = Calendar.CalendarList.get(calendarId);
    } catch (_) {
      throw new Error('Cannot read the configured calendar. Check its ID, calendar list, and Calendar service.');
    }
    if (!['owner', 'writer'].includes(calendar.accessRole)) {
      throw new Error('The configured calendar requires owner or writer access.');
    }
    console.log('Destination: ' + (calendar.summaryOverride || calendar.summary) + ' (' + calendar.id + ').');
    const eventsUrl = 'https://www.googleapis.com/calendar/v3/calendars/' +
      encodeURIComponent(calendar.id) + '/events';
    const checkins = fetchCheckins_(token, cutoff, runStarted);
    const headers = {Authorization: 'Bearer ' + ScriptApp.getOAuthToken()};
    console.log(checkins.length + ' eligible check-ins from ' + new Date(cutoff).toISOString() + '.');

    if (preview) {
      // Inspect a small sample so preview stays useful on a large first import.
      checkins.slice(0, 5).forEach(checkin => {
        const event = eventForCheckin_(checkin);
        const response = request_(eventsUrl + '/' + event.id, {headers}, 'Google Calendar');
        const status = response.getResponseCode();
        const states = {200: 'ID found', 410: 'deleted ID', 404: 'ID not found'};
        if (!states[status]) throw new Error('Google Calendar preview returned HTTP ' + status + '.');
        console.log(JSON.stringify({title: event.summary, start: event.start.dateTime, location: event.location,
          calendarStatus: states[status]}));
      });
      console.log('Preview inspected up to five IDs. New entries are confirmed only by successful inserts.');
      return;
    }

    let created = 0;
    let skipped = 0;
    for (const checkin of checkins) {
      checkDeadline_(runStarted);
      const event = eventForCheckin_(checkin);
      const response = request_(eventsUrl + '?sendUpdates=none', {
        method: 'post',
        contentType: 'application/json',
        headers,
        payload: JSON.stringify(event),
      }, 'Google Calendar');
      const status = response.getResponseCode();
      if (status >= 200 && status < 300 && responseJson_(response, 'Google Calendar')?.id === event.id) {
        created++;
      } else if (status === 409 &&
          responseJson_(response, 'Google Calendar')?.error?.errors?.some(error => error.reason === 'duplicate')) {
        skipped++;
      } else {
        throw new Error('Google Calendar insert was not confirmed (HTTP ' + status + '). Checkpoint retained.');
      }
    }
    properties.setProperty('LAST_SUCCESS', new Date(runStarted).toISOString());
    console.log('Sync complete. Created ' + created + ', existing or deleted IDs skipped ' + skipped + '.');
  });
}

function request_(url, options, service) {
  try {
    return UrlFetchApp.fetch(url, {...options, muteHttpExceptions: true, followRedirects: false});
  } catch (_) {
    throw new Error(service + ' request failed. Checkpoint retained.');
  }
}

function responseJson_(response, service) {
  try {
    return JSON.parse(response.getContentText());
  } catch (_) {
    throw new Error(service + ' returned invalid JSON. Checkpoint retained.');
  }
}

function fetchCheckins_(token, cutoff, runStarted) {
  const found = [];
  const seen = new Set();
  let previousTime = Infinity;
  // An extra one-record request distinguishes exactly 5,000 records from overflow.
  for (let page = 0; page <= MAX_PAGES; page++) {
    checkDeadline_(runStarted);
    const limit = page === MAX_PAGES ? 1 : PAGE_SIZE;
    const response = request_(
      'https://api.foursquare.com/v2/users/self/checkins?v=20231010&limit=' + limit + '&offset=' + page * PAGE_SIZE,
      {headers: {Authorization: 'Bearer ' + token}}, 'Foursquare');
    const status = response.getResponseCode();
    if (status !== 200) throw new Error('Foursquare returned HTTP ' + status + '. Checkpoint retained.');
    const data = responseJson_(response, 'Foursquare');
    const items = data?.response?.checkins?.items;
    if (data?.meta?.code !== 200 || !Array.isArray(items) || items.length > limit) {
      throw new Error('Unexpected Foursquare response. Checkpoint retained.');
    }
    for (const checkin of items) {
      const timestamp = checkin?.createdAt * 1000;
      if (typeof checkin?.id !== 'string' || !checkin.id ||
          !Number.isSafeInteger(checkin.createdAt) || timestamp < 0 || timestamp + EVENT_DURATION_MINUTES * 60000 > 8640000000000000) {
        throw new Error('Invalid check-in ID or timestamp. Checkpoint retained.');
      }
      if (timestamp > previousTime || seen.has(checkin.id)) {
        throw new Error('Foursquare history shifted or is out of order. Retry the sync.');
      }
      previousTime = timestamp;
      seen.add(checkin.id);
      if (timestamp < cutoff || timestamp > runStarted) continue;
      if (page === MAX_PAGES) throw new Error('Reached 5,000-check-in scan limit. Checkpoint retained.');
      found.push(checkin);
    }
    if (previousTime < cutoff || items.length < limit || page === MAX_PAGES) return found.reverse();
  }
}

function scheduleTimezone_(properties) {
  const timezone = properties.getProperty('SYNC_TIMEZONE') ?? 'Europe/London';
  try {
    new Intl.DateTimeFormat('en-US', {timeZone: timezone});
  } catch (_) {
    throw new Error('SYNC_TIMEZONE must be a valid timezone such as America/New_York.');
  }
  return timezone;
}

function installDailySync() {
  withLock_(() => {
    const properties = PropertiesService.getScriptProperties();
    parseTimestamp_(properties.getProperty('LAST_SUCCESS'), 'LAST_SUCCESS (complete a manual sync first)');
    const timezone = scheduleTimezone_(properties);
    if (syncTriggers_().length) {
      console.log('A clock trigger already exists. Use stopDailySync before changing its schedule.');
      return;
    }
    ScriptApp.newTrigger('syncSwarm').timeBased().atHour(4).everyDays(1).inTimezone(timezone).create();
    console.log('Daily sync installed for the 04:00-05:00 window in ' + timezone + '.');
  });
}

function stopDailySync() {
  withLock_(() => {
    syncTriggers_().forEach(trigger => ScriptApp.deleteTrigger(trigger));
    console.log('Daily sync stopped for this account.');
  });
}

function syncTriggers_() {
  return ScriptApp.getProjectTriggers().filter(trigger =>
    trigger.getHandlerFunction() === 'syncSwarm' && trigger.getEventType() === ScriptApp.EventType.CLOCK);
}
function eventForCheckin_(checkin) {
  const venue = checkin.venue || {};
  const location = venue.location || {};
  const address = Array.isArray(location.formattedAddress)
    ? location.formattedAddress.join(', ')
    : [location.address, location.city, location.country].filter(Boolean).join(', ');
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, checkin.id, Utilities.Charset.UTF_8);
  const hash = digest.map(byte => ((byte + 256) % 256).toString(16).padStart(2, '0')).join('');
  const start = checkin.createdAt * 1000;
  const description = ['Swarm check-in ID: ' + checkin.id];
  if (checkin.shout) description.push(String(checkin.shout));
  if (Number.isFinite(checkin.timeZoneOffset)) description.push('Original UTC offset (minutes): ' + checkin.timeZoneOffset);
  return {
    id: 'fsq' + hash,
    summary: venue.name || venue.id
      ? 'I was at ' + (venue.name || 'an unnamed venue') +
        (venue.id ? ' - https://foursquare.com/v/' + encodeURIComponent(venue.id) : '')
      : 'Swarm check-in',
    location: [venue.name, address].filter(Boolean).join(', '),
    description: description.join('\n\n'),
    start: {dateTime: new Date(start).toISOString()},
    end: {dateTime: new Date(start + EVENT_DURATION_MINUTES * 60000).toISOString()},
    transparency: 'transparent',
    visibility: 'private',
    reminders: {useDefault: false},
    extendedProperties: {private: {swarmCheckinId: checkin.id}},
  };
}

function checkDeadline_(runStarted) {
  if (Date.now() - runStarted > 240000) {
    throw new Error('Stopped before Apps Script time limit. Checkpoint retained. Rerun to continue.');
  }
}
