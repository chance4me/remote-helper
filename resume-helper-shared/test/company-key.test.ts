/** V5-177 One application per company: the company key and the queue's words. */
import { describe, expect, it } from 'vitest';
import { companyKey, queueSummary } from '../src';

describe('V5-177 companyKey: the same company however a board writes it', () => {
  it('case, accents, punctuation, "&" / "and" and endings like Inc / LLC / Ltd do not count', () => {
    const k = companyKey('Acme Research');
    expect(k).toBe('acme research');
    for (const name of ['ACME RESEARCH, INC.', ' acme  research llc ', 'Acme Research Ltd.', 'Acme-Research Corp', 'Ácme Research Co.']) expect(companyKey(name)).toBe(k);
    expect(companyKey('Smith & Wesson')).toBe(companyKey('Smith and Wesson, Inc.'));
    expect(companyKey('Acme Analytics')).not.toBe(k);
  });

  it('no real company name: null (never "the same company" as another job)', () => {
    for (const name of ['', '   ', null, undefined, 'Unknown company', 'Unknown', 'Confidential', 'Confidential Company', 'Stealth Startup', 'Stealth Mode Startup', 'N/A', 'Undisclosed'])
      expect(companyKey(name)).toBeNull();
    // real names that only contain such a word are companies
    expect(companyKey('Unknown Worlds Entertainment')).toBe('unknown worlds entertainment');
    expect(companyKey('Private Bank of Ohio')).toBe('private bank of ohio');
  });
});

describe('V5-177 queueSummary names the jobs skipped for their company', () => {
  it('counts each reason', () => {
    const skip = (reason: 'ready' | 'applied' | 'company_applied') => ({ jobId: 'j', title: 't', reason, taskId: null, resumeVersionId: null });
    expect(queueSummary({ created: [{ id: 't1', jobId: 'j1', status: 'queued' }], duplicates: [], skipped: [skip('company_applied'), skip('company_applied'), skip('applied')] })).toBe(
      'Queued 1 resume(s), 1 skipped: already applied, 2 skipped: company already applied to (one application per company).'
    );
  });
});
