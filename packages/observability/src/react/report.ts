/** @file A failure as text a person can pass on, and the links that fill it into their own mail or
 * browser. Nothing here sends anything. */
import type { FailureReason } from '@jini-ai/core/contracts/observability';
import { redactErrorText } from '@jini-ai/core/redaction';
import type { FailingName } from './failure-why.js';

/** Mail programs and browsers give up on long links. */
const MAX_MAIL_LINK = 2_000;
const MAX_WEB_LINK = 6_000;
const MAX_TITLE = 300;
const CUT = '\n(cut here; "Copy details" has all of it)';

type Translate = (key: string) => string;

export interface Report {
  readonly title: string;
  readonly body: string;
}

const masked = (text: string) => redactErrorText({ text });
const at = (time: number) => new Date(time).toISOString();

function reasonLines(reason: FailureReason, translate: Translate): string[] {
  return ['', masked(reason.text), `${translate('Times')}: ${reason.count}, ${translate('last')} ${at(reason.lastAt)}`,
    ...(reason.stack === undefined ? [] : [masked(reason.stack)])];
}

export function reportOf({ subject, appVersion, translate }: {
  subject: FailingName; appVersion: string | undefined; translate: Translate;
}): Report {
  const { kind, runs, failed, failure } = subject;
  const name = masked(subject.name);
  const version = failure.appVersion ?? appVersion;
  const reasons = failure.reasons.length === 0
    ? ['', translate('Nothing recorded says why it failed.')]
    : failure.reasons.flatMap(reason => reasonLines(reason, translate));
  return {
    title: `${translate('Failing')}: ${name}`,
    body: [
      `${translate('Name')}: ${name}`,
      `${translate('Kind')}: ${kind}`,
      ...(version === undefined ? [] : [`${translate('Version')}: ${version}`]),
      `${translate('Failed')}: ${failed} ${translate('of')} ${runs}`,
      `${translate('Last failed')}: ${at(failure.lastFailedAt)}`,
      `${translate('Still failing')}: ${translate(failure.stillFailing ? 'yes' : 'no')}`,
      ...reasons,
    ].join('\n'),
  };
}

/** As much of the start of `text` as takes at most `room` characters once encoded into a link. */
function encodedUpTo(text: string, room: number): string {
  // Half of a surrogate pair cannot be encoded.
  const whole = encodeURIComponent(text.replace(/\p{Surrogate}/gu, '\uFFFD'));
  if (whole.length <= room) return whole;
  const mark = encodeURIComponent(CUT);
  let kept = '';
  for (const point of text.replace(/\p{Surrogate}/gu, '\uFFFD')) {
    const next = encodeURIComponent(point);
    if (kept.length + next.length + mark.length > room) break;
    kept += next;
  }
  return kept + mark;
}

export function mailLink({ to, report }: { to: string; report: Report }): string {
  const head = `mailto:${encodeURIComponent(to).replace(/%40/g, '@')}?subject=${encodedUpTo(report.title, MAX_TITLE)}&body=`;
  return head + encodedUpTo(report.body.replace(/\r?\n/g, '\r\n'), MAX_MAIL_LINK - head.length);
}

/** Absent for anything but a web address. The body is fenced so that the page shows it as written. */
export function issueLink({ url, report }: { url: string; report: Report }): string | undefined {
  const page = webAddress(url);
  if (page === undefined) return undefined;
  const fence = encodeURIComponent('~~~');
  const newline = encodeURIComponent('\n');
  const head = `${page}${page.includes('?') ? '&' : '?'}title=${encodedUpTo(report.title, MAX_TITLE)}&body=${fence}${newline}`;
  const tail = `${newline}${fence}`;
  return head + encodedUpTo(report.body, MAX_WEB_LINK - head.length - tail.length) + tail;
}

function webAddress(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}
