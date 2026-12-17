/** V5-96 a new apply chat sends the data and the first questions in ONE message (one DeepSeek round less). */
import { describe, expect, it } from 'vitest';
import { buildApplyContext } from 'resume-helper-shared';

describe('V5-96 one DeepSeek message for a new form', () => {
  it('the setup message ends with the "ready" line the chat replaces by the questions', () => {
    const ctx = buildApplyContext({
      job: { id: 'j', title: 'Engineer', company: 'Acme', location: null, workModel: null, employmentType: null, salaryText: null, description: 'Build things.', url: 'https://x', applyUrl: null },
      company: null,
      profile: { id: 'p', name: 'Jane Doe', email: 'jane@outlook.com', fields: {} },
      resume: null
    } as never);
    const together = `${ctx.replace(/\s*Now reply only with \{"ready": true\}\.\s*$/, '')}\n\nMy first questions:\nq1`;
    expect(ctx).toMatch(/Now reply only with \{"ready": true\}\.$/);
    expect(together).not.toMatch(/"ready"/);
    expect(together.endsWith('My first questions:\nq1')).toBe(true);
  });
});
