/**
 * The end of "Autofill page": how many fields are filled, to check, and need you.
 * Only REQUIRED fields can need you: an optional question that could not be filled (Greenhouse "School" without a
 * matching suggestion, no answer) is left empty and marked skipped, so it never holds the application up.
 */
import type { PanelField } from './protocol';

export function finalCount(fields: PanelField[]): { done: number; check: number; need: number } {
  for (const f of fields) {
    if (f.required || f.kind === 'file' || f.current || !f.answer || (f.answer.status !== 'ok' && f.answer.optional)) continue;
    if (f.fill?.status === 'failed' || (f.answer.status !== 'ok' && f.fill?.status !== 'skipped')) {
      const why = (f.fill?.status === 'failed' ? f.fill.reason : f.answer.status !== 'ok' ? f.answer.reason : '') ?? '';
      f.fill = { id: f.localId, status: 'skipped', reason: `Optional, left empty${why ? ` (${why.replace(/\.$/, '')})` : ''}.` };
    }
  }
  const done = fields.filter((f) => f.fill?.status === 'filled').length;
  const check = fields.filter((f) => f.fill?.status === 'check').length;
  // (a required box left empty on purpose does not need you: the end date of a current job once "Current role" is
  // ticked, which the site greys out or hides; a box still empty on the page is caught before Next by needYouNow)
  // (a box that left the page while its step went on without it cannot need you: `gone`)
  const needFields = fields.filter(
    (f) => f.kind !== 'file' && f.required && !f.current && !f.gone && f.answer && !(f.answer.status !== 'ok' && f.answer.optional) && (f.answer.status !== 'ok' || f.fill?.status === 'failed')
  ).length;
  const needFiles = fields.filter((f) => f.kind === 'file' && f.required && f.fill?.status === 'failed').length;
  return { done, check, need: needFields + needFiles };
}
