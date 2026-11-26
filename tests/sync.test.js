const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8');
const NOW = Date.parse('2026-11-25T12:00:00Z');
const START = '2026-11-01T00:00:00Z';
const digest = id => createHash('sha256').update(id).digest();
const visit = (id, timestamp = NOW - 86400000) => ({id, createdAt: timestamp / 1000});

function harness(values = {}) {
  const properties = new Map(Object.entries({
    CALENDAR_ID: 'chosen@example.test', IMPORT_START: START, FOURSQUARE_ACCESS_TOKEN: 'fake', ...values,
  }));
  const events = new Map();
  const requests = [];
  const logs = [];
  const triggers = [];
  const state = {visits: [], calendarCreates: 0, calendarReads: [], role: 'owner', now: NOW};
  const context = vm.createContext({
    Date: class extends Date { static now() { return state.now; } },
    console: {log: line => logs.push(line)},
    PropertiesService: {getScriptProperties: () => ({
      getProperty: key => properties.get(key) ?? null,
      setProperty: (key, value) => properties.set(key, value),
    })},
    LockService: {getScriptLock: () => ({
      tryLock: () => !state.locked && (state.locked = true),
      releaseLock: () => { state.locked = false; },
    })},
    Calendar: {CalendarList: {get: id => {
      state.calendarReads.push(id);
      return {id, summary: 'My calendar', accessRole: state.role};
    }}},
    CalendarApp: {createCalendar: () => {
      state.calendarCreates++;
      return {getId: () => 'dedicated@example.test'};
    }},
    Utilities: {
      DigestAlgorithm: {SHA_256: 'sha256'}, Charset: {UTF_8: 'utf8'},
      computeDigest: (_, id) => Int8Array.from(digest(id)).slice().reduce((bytes, byte) => {
        bytes.push(byte);
        return bytes;
      }, []),
    },
    ScriptApp: {
      EventType: {CLOCK: 'CLOCK'},
      getOAuthToken: () => 'fake-google-token',
      getProjectTriggers: () => [...triggers],
      deleteTrigger: trigger => triggers.splice(triggers.indexOf(trigger), 1),
      newTrigger: handler => {
        const settings = {};
        const builder = {
          timeBased: () => builder,
          atHour: hour => { settings.hour = hour; return builder; },
          everyDays: days => { settings.days = days; return builder; },
          inTimezone: zone => { settings.zone = zone; return builder; },
          create: () => triggers.push({
            getHandlerFunction: () => handler, getEventType: () => 'CLOCK', settings,
          }),
        };
        return builder;
      },
    },
    UrlFetchApp: {fetch: (url, options) => {
      const parsed = new URL(url);
      requests.push(parsed);
      const reply = (status, body) => ({
        getResponseCode: () => status,
        getContentText: () => JSON.stringify(body),
      });
      if (parsed.hostname === 'api.foursquare.com') {
        const offset = Number(parsed.searchParams.get('offset'));
        const limit = Number(parsed.searchParams.get('limit'));
        return reply(200, state.response ?? {
          meta: {code: 200}, response: {checkins: {items: state.visits.slice(offset, offset + limit)}},
        });
      }
      if (options.method !== 'post') {
        const item = events.get(parsed.pathname.split('/').at(-1));
        return item ? reply(200, item) : reply(404, {});
      }
      const event = JSON.parse(options.payload);
      if (state.failId === event.extendedProperties.private.swarmCheckinId) return reply(503, {});
      if (events.has(event.id)) return reply(409, {error: {errors: [{reason: 'duplicate'}]}});
      events.set(event.id, event);
      return state.badInsert ? reply(200, {}) : reply(200, event);
    }},
  });
  vm.runInContext(code, context);
  return {run: name => vm.runInContext(name, context), state, properties, events, requests, logs, triggers};
}

test('preview identifies destination and samples IDs without writing', () => {
  const h = harness();
  h.state.visits = [visit('one')];
  h.run('previewSync()');
  assert.match(h.logs.join('\n'), /My calendar.*chosen@example.test/);
  assert.match(h.logs.join('\n'), /1 eligible.*[\s\S]*ID not found/);
  assert.equal(h.events.size, 0);
  assert.equal(h.properties.has('LAST_SUCCESS'), false);
});

test('repeat imports preserve ID, event contents, and append-only behavior', () => {
  const h = harness();
  h.state.visits = [{...visit('one'), venue: {id: 'place-1', name: 'Library', location: {address: 'Main St'}},
    shout: 'Reading', timeZoneOffset: -300}];
  h.run('syncSwarm()');
  const id = 'fsq' + digest('one').toString('hex');
  const event = h.events.get(id);
  assert.equal(event.summary, 'I was at Library - https://foursquare.com/v/place-1');
  assert.equal(event.location, 'Library, Main St');
  assert.match(event.description, /Reading/);
  assert.equal(event.start.dateTime, '2026-11-24T12:00:00.000Z');
  assert.equal(event.end.dateTime, '2026-11-24T12:30:00.000Z');
  assert.equal(event.visibility, 'private');
  assert.equal(event.transparency, 'transparent');
  assert.deepEqual(event.reminders, {useDefault: false});
  h.state.visits[0].venue.name = 'Renamed';
  h.run('syncSwarm()');
  assert.match(h.logs.at(-1), /Created 0/);
  h.state.visits = [];
  h.run('syncSwarm()');
  assert.equal(h.events.get(id), event);
});

test('partial failure retains checkpoint and retry keeps completed inserts', () => {
  const previous = '2026-11-23T12:00:00Z';
  const h = harness({LAST_SUCCESS: previous});
  h.state.visits = [visit('second'), visit('first', NOW - 2 * 86400000)];
  h.state.failId = 'second';
  assert.throws(() => h.run('syncSwarm()'), /503/);
  assert.equal(h.events.size, 1);
  assert.equal(h.properties.get('LAST_SUCCESS'), previous);
  h.state.failId = undefined;
  h.run('syncSwarm()');
  assert.equal(h.events.size, 2);
  assert.equal(h.properties.get('LAST_SUCCESS'), new Date(NOW).toISOString());
});

test('pagination handles equal instants across pages and inclusive cutoff', () => {
  const cutoff = Date.parse(START);
  const h = harness();
  h.state.visits = Array.from({length: 251}, (_, i) => visit(String(i), cutoff));
  h.state.visits.push(visit('too old', cutoff - 1000));
  h.run('syncSwarm()');
  assert.equal(h.events.size, 251);
  assert.deepEqual(h.requests.filter(url => url.hostname === 'api.foursquare.com')
    .map(url => url.searchParams.get('offset')), ['0', '250']);
});

test('pagination distinguishes the exact limit, older sentinel, and overflow', () => {
  const h = harness();
  h.state.visits = Array.from({length: 5000}, (_, i) => visit(String(i)));
  h.run('previewSync()');
  assert.match(h.logs.join('\n'), /5000 eligible/);
  h.state.visits.push(visit('older', Date.parse(START) - 1000));
  h.run('previewSync()');
  h.state.visits[5000] = visit('overflow');
  assert.throws(() => h.run('syncSwarm()'), /scan limit/);
  assert.equal(h.events.size, 0);
});

test('unordered pages, duplicate history IDs, and invalid responses fail before writes', () => {
  const h = harness();
  h.state.visits = [visit('old', Date.parse(START) - 1000), visit('new')];
  assert.throws(() => h.run('syncSwarm()'), /out of order/);
  h.state.visits = [visit('same'), visit('same')];
  assert.throws(() => h.run('syncSwarm()'), /shifted/);
  h.state.response = {meta: {code: 200}};
  assert.throws(() => h.run('syncSwarm()'), /Unexpected Foursquare/);
  assert.equal(h.events.size, 0);
  assert.equal(h.properties.has('LAST_SUCCESS'), false);
});

test('explicit offsets and overlap select instants and ignore future records', () => {
  const h = harness({IMPORT_START: '2026-11-01T00:00:00-05:00', LAST_SUCCESS: '2026-11-23T12:00:00Z'});
  const cutoff = Date.parse('2026-11-16T12:00:00Z');
  h.state.visits = [visit('future', NOW + 1000), visit('edge', cutoff), visit('outside', cutoff - 1000)];
  h.run('syncSwarm()');
  assert.equal(h.events.size, 1);
  assert.equal(h.events.values().next().value.summary, 'Swarm check-in');
  assert.equal(h.run("parseTimestamp_('2026-11-01T00:00:00-05:00', 'test')"),
    Date.parse('2026-11-01T05:00:00Z'));
  for (const value of ['2026-11-01T00:00:00', '2026-02-30T00:00:00Z', '2026-11-01']) {
    h.properties.set('IMPORT_START', value);
    assert.throws(() => h.run('previewSync()'), /explicit timezone/);
  }
});

test('legacy destination is read only, explicit destination wins, and access is checked', () => {
  const h = harness({CALENDAR_ID: null, PILOT_CALENDAR_ID: 'legacy', LAST_SUCCESS: START});
  h.run('previewSync()');
  assert.equal(h.state.calendarReads.at(-1), 'legacy');
  assert.throws(() => h.run('createPrivateCalendar()'), /already configured/);
  h.properties.set('CALENDAR_ID', 'new');
  h.state.role = 'reader';
  assert.throws(() => h.run('syncSwarm()'), /owner or writer/);
  assert.equal(h.state.calendarReads.at(-1), 'new');
  assert.equal(h.properties.get('LAST_SUCCESS'), START);
  h.properties.delete('CALENDAR_ID');
  h.properties.delete('PILOT_CALENDAR_ID');
  h.run('createPrivateCalendar()');
  assert.equal(h.state.calendarCreates, 1);
  assert.equal(h.properties.get('CALENDAR_ID'), 'dedicated@example.test');
  assert.equal(h.properties.get('LAST_SUCCESS'), START);
});

test('unconfirmed insert never advances the checkpoint', () => {
  const h = harness({LAST_SUCCESS: START});
  h.state.visits = [visit('one')];
  h.state.badInsert = true;
  assert.throws(() => h.run('syncSwarm()'), /not confirmed/);
  assert.equal(h.properties.get('LAST_SUCCESS'), START);
});

test('clock triggers are installed once in the selected timezone and removed selectively', () => {
  const h = harness({SYNC_TIMEZONE: 'America/New_York'});
  assert.throws(() => h.run('installDailySync()'), /manual sync first/);
  h.properties.set('LAST_SUCCESS', START);
  h.properties.set('SYNC_TIMEZONE', 'Invalid/Zone');
  assert.throws(() => h.run('installDailySync()'), /valid timezone/);
  h.properties.set('SYNC_TIMEZONE', 'America/New_York');
  const other = {getHandlerFunction: () => 'syncSwarm', getEventType: () => 'ON_OPEN'};
  h.triggers.push(other);
  h.run('installDailySync()');
  h.run('installDailySync()');
  assert.equal(h.triggers.length, 2);
  assert.deepEqual({...h.triggers[1].settings}, {hour: 4, days: 1, zone: 'America/New_York'});
  h.run('stopDailySync()');
  assert.deepEqual(h.triggers, [other]);
});
