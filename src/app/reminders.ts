// reminders set on a date in a page. this computer shows them when they are due, and any that came due
// while morrow was closed as soon as it opens
import { inlineText } from '../core/doc';
import { displayTitle } from '../core/model';
import type { DocNode, PageId, PageMeta, WorkspaceState } from '../core/model';
type Pages = WorkspaceState['pages'];
import { parseDateKey } from '../core/daily';
import { formatRepeat, nextOccurrence, parseRepeat } from '../core/repeat';
import { desktop } from './platform/desktop';
import { newId } from './platform/files';
import { getPreferences, setPreferences } from './platform/preferences';
import type { Reminder } from './platform/preferences';
import { dateLocale, t } from './i18n';
import { isEffectivelyTrashed } from '../core/tree';
import { getSession, getState } from './workspace';
import { zonedMoment } from './zones';

const CHECK_EVERY_MS = 30_000;

export function remindersFor(pageId: string, date: string): Reminder[] {
  return getPreferences().reminders.filter((item) => item.pageId === pageId && item.date === date);
}

// a reminder on the day at the given time. a date that repeats reminds again on each of its days
export function addReminder(
  pageId: string,
  date: string,
  hour: number,
  minute = 0,
  repeat?: string | null,
): void {
  const day = parseDateKey(date);
  if (!day) return;
  // in the time zone picked in settings, or this computer's
  const at = zonedMoment(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute);
  const reminders = getPreferences().reminders.filter(
    (item) => !(item.pageId === pageId && item.date === date),
  );
  setPreferences({
    reminders: [...reminders, { id: newId(), pageId, date, at, ...(repeat ? { repeat } : {}) }],
  });
}

// a reminder at a moment of its own, such as an hour before a task starts, kept with the task's day
export function setReminderAt(pageId: string, date: string, at: number, repeat?: string | null): void {
  const reminders = getPreferences().reminders.filter(
    (item) => !(item.pageId === pageId && item.date === date),
  );
  setPreferences({
    reminders: [...reminders, { id: newId(), pageId, date, at, ...(repeat ? { repeat } : {}) }],
  });
}

// a task's reminders, as many as it has, such as a week before it and half an hour before. they replace
// the ones it had
export function setRemindersAt(pageId: string, date: string, ats: number[], repeat?: string | null): void {
  const reminders = getPreferences().reminders.filter(
    (item) => !(item.pageId === pageId && item.date === date),
  );
  // one whose moment has passed, a week early for a task tomorrow, waits for the date's next time if it
  // repeats, and is left out if not
  const added = [...new Set(ats)].flatMap((at): Reminder[] => {
    let item: Reminder | null = { id: newId(), pageId, date, at, ...(repeat ? { repeat } : {}) };
    for (let step = 0; item && item.at <= Date.now() && step < 400; step++) item = nextReminder(item);
    return item && item.at > Date.now() ? [item] : [];
  });
  setPreferences({ reminders: [...reminders, ...added] });
}

// the reminder a repeating one leaves behind when it goes off, as long before the date's next day as it
// was before this one, so one set a day early stays a day early
export function nextReminder(item: Reminder): Reminder | null {
  const parsed = item.repeat ? parseRepeat(item.repeat) : null;
  const fired = new Date(item.at);
  const next = parsed ? nextOccurrence(item.date, parsed.rule, fired) : null;
  const day = next ? parseDateKey(next.date) : null;
  const was = parseDateKey(item.date);
  if (!next || !day || !was) return null;
  const at = (on: Date) =>
    zonedMoment(on.getFullYear(), on.getMonth(), on.getDate(), fired.getHours(), fired.getMinutes());
  return {
    id: newId(),
    pageId: item.pageId,
    date: next.date,
    at: item.at + at(day) - at(was),
    repeat: formatRepeat(next.rule),
  };
}

export function removeReminders(pageId: string, date: string): void {
  setPreferences({
    reminders: getPreferences().reminders.filter((item) => !(item.pageId === pageId && item.date === date)),
  });
}

// the words written before the date in the page, "Food for cats" in "Food for cats @Tuesday", so the
// notification says what the reminder is about. null when the date stands alone
export function reminderText(doc: DocNode | undefined, date: string): string | null {
  let found: string | null = null;
  const visit = (node: DocNode): void => {
    if (found !== null) return;
    const children = node.content ?? [];
    const at = children.findIndex((child) => child.type === 'dateMention' && child.attrs?.date === date);
    if (at >= 0) {
      const before = children
        .slice(0, at)
        .map((child) => (child.type === 'hardBreak' ? '\n' : inlineText(child)))
        .join('')
        .split('\n')
        .pop()!
        .replace(/[\s,:;–—-]+$/, '')
        .trim();
      found = before.slice(0, 120);
      return;
    }
    children.forEach(visit);
  };
  if (doc) visit(doc);
  return found || null;
}

// S12: what a due reminder may say. An encrypted or unreadable
// page's title and the words before its date are its content — the
// desktop notification gets a generic notice instead, the date
// itself is the reminder's own.
export function reminderNotice(
  page: PageMeta,
  doc: DocNode | undefined,
  date: string,
  unreadable: ReadonlySet<PageId>,
): { title: string; body: string } {
  const day = parseDateKey(date);
  const when = day
    ? day.toLocaleDateString(dateLocale(), { weekday: 'long', day: 'numeric', month: 'long' })
    : date;
  if (page.encrypted || unreadable.has(page.id))
    return { title: 'Morrow', body: t('reminders.body', { date: when }) };
  const text = reminderText(doc, date);
  return { title: displayTitle(page), body: t('reminders.body', { date: text ?? when }) };
}

// patrol2032: which due reminders may speak and which repeats
// live on. A page in the trash — itself or under a trashed
// ancestor, the same rule visibleTitleOf uses — is let go
// quietly: no notification with its title/body, and its repeat
// is not rescheduled forever.
export function dueReminderPlan(
  pages: Pages,
  due: Reminder[],
  now: number,
): { notify: Reminder[]; again: Reminder[] } {
  void now;
  const live = due.filter((item) => pages[item.pageId] && !isEffectivelyTrashed(pages, item.pageId));
  return { notify: live, again: live.flatMap((item) => nextReminder(item) ?? []) };
}

function remind(now = Date.now()): void {
  const { reminders } = getPreferences();
  const due = reminders.filter((item) => item.at <= now);
  if (!due.length) return;
  const { pages } = getState();
  const plan = dueReminderPlan(pages, due, now);
  // repeating ones are set again for their next day
  setPreferences({ reminders: [...reminders.filter((item) => item.at > now), ...plan.again] });
  for (const item of plan.notify) {
    const page = pages[item.pageId]!;
    const notice = reminderNotice(page, getState().docs[page.id], item.date, getSession().unreadable);
    desktop?.notify?.(notice.title, notice.body, page.id);
  }
}

export function startReminders(): () => void {
  remind();
  const timer = setInterval(() => remind(), CHECK_EVERY_MS);
  return () => clearInterval(timer);
}
