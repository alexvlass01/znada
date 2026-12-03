'use strict';

// BUG-056. The event journal row in Settings formatted its date with a bare
// `toLocaleString()`. Without a locale Chromium uses the language of the Windows interface
// (`app.getLocale()`), so a journal entry appeared in the Windows language next to the app's
// own text in another one.
//
// Passing the locale is NOT enough, and this test exists mostly to keep that fact: with no
// options CLDR renders the "short numeric" pattern, and uk/ru/de/pl/tr all come out as
// `24.11.2026, 22:15:00` — the same string the system locale gives. The month name only
// appears with dateStyle/timeStyle, which is what formatDetailsDate ('Подробнее') already
// uses. So the journal must go through formatDetailsDate. The options requirement is
// asserted portably below: the SAME locale with and without options must produce different
// strings, whatever the host OS language is. BUG-056 is exactly the "Windows language !=
// app language" case; comparing against the default locale would only pass where the
// two already match.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(ROOT, 'renderer', 'renderer.js'), 'utf8').split('\r\n').join('\n');

let passed = 0;
function ok(name, condition) {
  assert.ok(condition, name);
  console.log(`  OK ${name}`);
  passed++;
}

function functionSource(name) {
  const start = source.search(new RegExp(`\\n(async )?function ${name}\\(`));
  assert.ok(start >= 0, `missing function ${name}`);
  const bodyStart = source.indexOf('{', source.indexOf(')', start));
  let depth = 0;
  for (let i = bodyStart; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(start + 1, i + 1);
    }
  }
  throw new Error(`unterminated function ${name}`);
}

function element() {
  return {
    children: [], textContent: '', className: '',
    set innerHTML(_v) { this.children = []; },
    appendChild(child) { this.children.push(child); return child; },
  };
}

// Every date the renderer builds reports which locale and which options it was given.
// `locale === undefined` is the original defect: "let Windows decide". The renderer reaches
// the date through Intl.DateTimeFormat (formatDetailsDate) and falls back to
// Date#toLocaleString, so both are watched.
const dateCalls = [];
const RealDate = Date;
const RealDateTimeFormat = Intl.DateTimeFormat;
class RecordingDate extends RealDate {
  toLocaleString(locale, options) {
    dateCalls.push({ locale, options });
    return `date(${locale === undefined ? 'system' : locale}${options ? '+options' : ''})`;
  }
}
function RecordingDateTimeFormat(locale, options) {
  dateCalls.push({ locale, options });
  return new RealDateTimeFormat(locale, options);
}
RecordingDateTimeFormat.prototype = RealDateTimeFormat.prototype;
RecordingDateTimeFormat.supportedLocalesOf = RealDateTimeFormat.supportedLocalesOf;

const DICTS = {
  uk: { 'journal.wallpaperAuto': 'Автоматична зміна шпалер', 'journal.failedNote': 'збій' },
  de: { 'journal.wallpaperAuto': 'Automatischer Wechsel der Hintergrundbilder', 'journal.failedNote': 'Fehler' },
};
const entries = [
  { channel: 'wallpaper-auto', kind: 'failure', messageKey: 'journal.wallpaperAuto', atMs: 1764010500000 },
];

function makeContext(lang) {
  const list = element();
  const ctx = {
    $: (sel) => (sel === '#eventLogList' ? list : null),
    document: { createElement: () => element(), documentElement: { lang } },
    t: (key) => (DICTS[lang] || DICTS.uk)[key] || key,
    window: { api: { eventLogGet: async () => ({ entries }) } },
    Date: RecordingDate,
    Intl: { DateTimeFormat: RecordingDateTimeFormat },
  };
  vm.createContext(ctx);
  vm.runInContext([
    functionSource('detailsLocale'),
    functionSource('formatDetailsDate'),
    functionSource('renderEventLog'),
  ].join('\n'), ctx);
  return { ctx, list };
}

// The journal row must not build its own date call at all: a copy of the old defect, even a
// "fixed" one that only passes a locale, would pass every formatting check on some hosts.
const journalBody = functionSource('renderEventLog');
ok('the journal row formats through formatDetailsDate', /formatDetailsDate\(en\.atMs\)/.test(journalBody));
ok('the journal row builds no date call of its own', !/new Date\(/.test(journalBody) && !/\.toLocaleString\(/.test(journalBody));

(async () => {
  console.log('journal dates follow the app language (BUG-056)');

  for (const lang of ['uk', 'de']) {
    dateCalls.length = 0;
    const { ctx, list } = makeContext(lang);
    await ctx.renderEventLog();
    const call = dateCalls[0];
    ok(`${lang}: the date is asked for the page language`, dateCalls.length === 1 && call.locale === lang);
    ok(`${lang}: the date is asked with real formatting options`,
      !!call.options && call.options.dateStyle === 'medium' && call.options.timeStyle === 'short');
    ok(`${lang}: the row renders`, list.children.length === 1);
  }

  // The reason the options are required, shown rather than assumed. The two calls
  // below are both pinned to the page language, so the fact they differ is portable:
  // it does not depend on the OS interface language (BUG-056 is exactly the case
  // "Windows language != app language"; the suite must not require them to match).
  // With no options CLDR renders the short numeric pattern; dateStyle/timeStyle is
  // what turns the same locale into a real localized form.
  const atMs = entries[0].atMs;
  const plainUk = new RealDate(atMs).toLocaleString('uk');
  const styledUk = new RealDate(atMs).toLocaleString('uk', { dateStyle: 'medium', timeStyle: 'short' });
  ok("'uk' without options is not enough to localize the row", plainUk !== styledUk);
  // Informational only, deliberately not an assert: what the host OS would have
  // printed. On a host whose OS language already matches, this equals plainUk; on
  // every other host (the BUG-056 case) it does not - neither may fail the suite.
  console.log(`  (host default locale would render the same date as: ${new RealDate(atMs).toLocaleString()})`);

  // A live language switch (refreshTexts -> renderEventLog) re-dates the row in the new
  // language instead of keeping the previous one.
  const { ctx, list } = makeContext('uk');
  await ctx.renderEventLog();
  ctx.document.documentElement.lang = 'de';
  dateCalls.length = 0;
  const second = ctx;
  // The dictionaries and t() in the harness are bound to the first language; only the
  // locale path matters for this assertion, so it is read from the recorded call.
  await second.renderEventLog();
  ok('after a language switch the row asks for the new language', dateCalls.length === 1 && dateCalls[0].locale === 'de');
  ok('the row is still rendered after the switch', list.children.length === 1);

  console.log(`\nAll ${passed} journal-date-locale tests passed.`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
