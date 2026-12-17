/**
 * The 8 platforms' logs (Ashby, Breezy, Greenhouse, Gusto, Lever, Rippling, Workable, Workday), 2026-12-07: the answer
 * rules and checks that do not need a page.
 *
 * V5-152 Lever (myLaurel) "Address URL ✱" (name "urls[Address]") was read as the street address: it is a link box,
 *        filled with the profile's website, else its LinkedIn (never a made-up address). "Street Address" stays the
 *        street address.
 * V5-153 Values the site typed in itself that are not the profile's are put right: Workday read the resume and typed
 *        Postal Code "62443" for a Longwood, FL address; CONMED's Workday picked Country "Greece" and Country Phone
 *        Code "Greece (+30)" (then refused the US phone number as "not valid for this region"). The same value in
 *        another form (ZIP+4, phone formats, "United States of America") is left alone.
 * V5-154 The form found emptied right before Submit (the tab reloaded while it waited, Afresh): filled again once.
 * V5-164 Greenhouse (GuidePoint) required "Have you been referred by an employee …? If so, please list." stopped the
 *        job (DeepSeek was not sure): "No". "Referred by" / "Employee referral name": "N/A". "How were you referred"
 *        stays a "how did you hear" question. One box for "City, State & Zip Code": all three.
 * V5-165 Workday (Velera) required "X" in "Social Network URLs": DeepSeek made up "https://www.brian.com" (the site
 *        said "Invalid Twitter username"). "X" is a link question now: only a link from the profile or resume.
 * V5-166 Workday (Evolent) required "government issued photo ID" upload: we do not have it, so the step stops with
 *        that named (it was "Clicked Save and Continue but the page did not change").
 * V5-167 A verification email of ANOTHER company's Workday site (CFA Institute's, opened in Verra Mobility's tab:
 *        "Invalid Token") is never used for this job.
 */
import { describe, expect, it } from 'vitest';
import { detectMeaning, extractLink, isLinkLabel, isLinkQuestion, otherTenantLink, type FormField } from 'resume-helper-shared';
import { countryCodeText, countryKey, factDiffers, isReferralText, isSourceQuestion, ruleAnswer, type RuleContext } from '../src/autofill/rules';
import { formLost, missingUploads, uploadAsk } from '../src/autofill/service';

const profile: RuleContext['profile'] = {
  name: 'Pat Lee',
  email: 'pat@outlook.com',
  fields: {
    phone: '+1 (302) 536-9348',
    linkedin: 'https://linkedin.com/in/patlee',
    address1: '1511 Monica Joy Cir',
    city: 'Longwood',
    state: 'FL',
    postalCode: '32779',
    country: 'United States'
  }
};
const ctx: RuleContext = { profile, coverLetter: null };
const field = (patch: Partial<FormField>): FormField => ({ id: 'f1', kind: 'text', label: 'x', required: false, ...patch });

describe('V5-152 Lever "Address URL" is a link box, not the street address', () => {
  it('the label and the urls[…] name say link: no place meaning', () => {
    expect(isLinkLabel('Address URL')).toBe(true);
    expect(detectMeaning('Address URL')).toBeNull();
    expect(detectMeaning('Address', { name: 'urls[Address]' })).toBeNull();
    expect(detectMeaning('Street Address')).toBe('address1');
    expect(detectMeaning('Address Line 1')).toBe('address1');
    expect(detectMeaning('City')).toBe('city');
  });

  it('required: the website, else LinkedIn; optional: left empty', () => {
    expect(ruleAnswer(field({ label: 'Address URL', required: true }), ctx)).toMatchObject({ status: 'ok', text: 'https://linkedin.com/in/patlee' });
    const withSite = { ...ctx, profile: { ...profile, fields: { ...profile.fields, website: 'https://patlee.dev' } } };
    expect(ruleAnswer(field({ label: 'Address URL', required: true }), withSite)).toMatchObject({ status: 'ok', text: 'https://patlee.dev' });
    expect(ruleAnswer(field({ label: 'Address URL' }), ctx)).toMatchObject({ status: 'none', optional: true });
    // no link in the profile at all: no rule answer (never a made-up address)
    const none = { ...ctx, profile: { ...profile, fields: { ...profile.fields, linkedin: '' } } };
    expect(ruleAnswer(field({ label: 'Address URL', required: true }), none)).toBeNull();
  });
});

describe('V5-153 the profile is the truth for contact facts and the country', () => {
  const text = (meaning: string, current: string) => ({ kind: 'text' as const, meaning, current });
  it('a different value the site typed is replaced; the same value in another form is kept', () => {
    expect(factDiffers(text('postalCode', '62443'), profile)).toBe(true);
    expect(factDiffers(text('postalCode', '32779-1234'), profile)).toBe(false);
    expect(factDiffers(text('phone', '(302) 536-9348'), profile)).toBe(false);
    expect(factDiffers(text('phone', '3025369349'), profile)).toBe(true);
    expect(factDiffers(text('email', 'Pat@Outlook.com'), profile)).toBe(false);
    expect(factDiffers(text('address1', '1511 Monica Joy Circle'), profile)).toBe(false);
    expect(factDiffers(text('address1', '22 Main St'), profile)).toBe(true);
    expect(factDiffers(text('city', 'Longwood'), profile)).toBe(false);
    expect(factDiffers(text('postalCode', ''), profile)).toBe(false);
  });

  it('CONMED: Country "Greece" and Country Phone Code "Greece (+30)" are not the profile\'s', () => {
    const list = (label: string, meaning: string | undefined, current: string) => ({ kind: 'single_choice' as const, label, meaning, current });
    expect(factDiffers(list('Country', 'country', 'Greece'), profile)).toBe(true);
    expect(factDiffers(list('Country', 'country', 'United States of America'), profile)).toBe(false);
    expect(factDiffers(list('Country Phone Code', undefined, 'Greece (+30)'), profile)).toBe(true);
    expect(factDiffers(list('Country Phone Code', undefined, 'United States of America (+1)'), profile)).toBe(false);
    expect(factDiffers(list('Country Phone Code', undefined, 'Canada (+1)'), profile)).toBe(true);
    // other lists, and a profile with no country, are never touched
    expect(factDiffers(list('Phone Device Type', undefined, 'Landline'), profile)).toBe(false);
    const noCountry = { ...profile, fields: { city: 'Paris' } };
    expect(factDiffers(list('Country', 'country', 'France'), noCountry)).toBe(false);
    expect(countryKey('USA')).toBe(countryKey('United States of America'));
    expect(countryKey('UK')).toBe(countryKey('United Kingdom'));
  });

  it('their answers when the list was not read (it showed the site\'s own choice): the profile\'s, by its text', () => {
    expect(ruleAnswer(field({ label: 'Country', kind: 'single_choice', meaning: 'country', required: true, current: 'Greece' }), ctx)).toMatchObject({ status: 'ok', text: 'United States' });
    expect(ruleAnswer(field({ label: 'Country Phone Code', kind: 'single_choice', required: true, current: 'Greece (+30)' }), ctx)).toMatchObject({ status: 'ok', text: 'United States of America (+1)' });
    expect(countryCodeText({ phone: '+44 7700 900123', country: 'United Kingdom' })).toBe('United Kingdom (+44)');
    expect(countryCodeText({})).toBeNull();
  });
});

describe('V5-154 a form emptied before Submit', () => {
  type Panel = Parameters<typeof formLost>[0][number];
  const ours = (sig: string, kind: Panel['kind'] = 'text'): Panel => ({
    frameId: 0,
    sig,
    kind,
    required: true,
    answer: { id: sig, status: 'ok', text: 'x', source: 'profile' },
    fill: { id: sig, status: 'filled' }
  });
  const now = (sig: string, current: string, kind: Panel['kind'] = 'text') => ({ frameId: 0, sig, current, kind, required: true });
  const fields = [ours('First Name'), ours('Last Name'), ours('Email', 'email'), ours('Gender', 'single_choice')];

  it('most typed answers gone: the form was lost (filled again once)', () => {
    expect(formLost(fields, [now('First Name', ''), now('Last Name', ''), now('Email', '', 'email'), now('Gender', 'Male', 'single_choice')]).lost).toBe(true);
  });
  it('one box empty, or every answer there: not lost', () => {
    expect(formLost(fields, [now('First Name', 'Pat'), now('Last Name', ''), now('Email', 'pat@outlook.com', 'email')]).lost).toBe(false);
    expect(formLost(fields, [now('First Name', 'Pat'), now('Last Name', 'Lee'), now('Email', 'pat@outlook.com', 'email')]).lost).toBe(false);
  });
  it('the boxes were drawn again (no match by place): the required boxes of the page decide', () => {
    expect(formLost(fields, [now('a', ''), now('b', ''), now('c', 'x')]).lost).toBe(true);
    expect(formLost(fields, [now('a', 'Pat'), now('b', 'Lee'), now('c', '')]).lost).toBe(false);
  });
});

describe('V5-164 referral text boxes and one "City, State & Zip" box', () => {
  it('GuidePoint: "Have you been referred …? If so, please list." = No; a name box = N/A', () => {
    const q = 'Have you been referred by an employee of GuidePoint Security, Organization, or Career Center? If so, please list.';
    expect(isReferralText(q)).toBe(true);
    expect(ruleAnswer(field({ label: q, required: true }), ctx)).toMatchObject({ status: 'ok', text: 'No' });
    expect(ruleAnswer(field({ label: 'Referred by', required: true }), ctx)).toMatchObject({ status: 'ok', text: 'N/A' });
    expect(ruleAnswer(field({ label: 'Employee Referral Name', required: true }), ctx)).toMatchObject({ status: 'ok', text: 'N/A' });
  });
  it('"How were you referred" / "Referral source" stay "how did you hear" questions; optional ones are not forced', () => {
    expect(isSourceQuestion('How were you referred to this job?')).toBe(true);
    expect(isReferralText('How were you referred to this job?')).toBe(false);
    expect(isReferralText('Referral source')).toBe(false);
    expect(ruleAnswer(field({ label: 'Referred by' }), ctx)).toBeNull();
  });
  it('"City, State & Zip Code" in one box: "Longwood, FL 32779" (it got only "Longwood")', () => {
    expect(ruleAnswer(field({ label: 'City, State & Zip Code', required: true, meaning: 'city' }), ctx)).toMatchObject({ status: 'ok', text: 'Longwood, FL 32779' });
    expect(ruleAnswer(field({ label: 'City', required: true, meaning: 'city' }), ctx)).toMatchObject({ status: 'ok', text: 'Longwood' });
  });
});

describe('V5-165 Workday "X" in Social Network URLs is a link question', () => {
  it('only a real link: DeepSeek\'s made-up one is dropped (a required one then needs you)', () => {
    expect(isLinkQuestion({ label: 'X', kind: 'text', section: 'Social Network URLs' })).toBe(true);
    expect(isLinkQuestion({ label: 'X', kind: 'text' })).toBe(true);
    expect(isLinkQuestion({ label: 'Facebook', kind: 'text', section: 'Social Network URLs' })).toBe(true);
    expect(isLinkQuestion({ label: 'Excel skills', kind: 'text', section: 'Application Questions' })).toBe(false);
    expect(isLinkQuestion({ label: 'Job Title', kind: 'text', section: 'Work Experience' })).toBe(false);
  });
});

describe('V5-166 a required upload we do not have stops the step with its name', () => {
  type P = Parameters<typeof missingUploads>[0][number];
  const id: P = {
    frameId: 0,
    sig: 'id-upload',
    kind: 'file',
    required: true,
    current: '',
    label:
      'To ensure a secure hiring process we have implemented several identity verification steps, including submission of a government issued photo ID. We conduct identity verification during interviews.',
    fill: { id: 'f2', status: 'failed', reason: 'A required upload we do not have (transcript, portfolio…): attach it by hand.' }
  };
  const resume: P = { frameId: 0, sig: 'resume', kind: 'file', required: true, current: 'Pat Lee Resume.pdf', label: 'Resume/CV', fill: { id: 'f1', status: 'filled' }, attached: { kind: 'resume', fileName: 'Pat Lee Resume.pdf' } };
  it('Evolent: the photo ID upload is named; the resume (attached) is not', () => {
    expect(missingUploads([id, resume], [id, resume]).map((f) => f.sig)).toEqual(['id-upload']);
    expect(uploadAsk(id.label)).toBe('To ensure a secure hiring process we have implemented several identity verification steps, including submission of a government issued photo ID.');
    expect(uploadAsk('Transcript')).toBe('Transcript');
  });
  it('an optional one, or one filled meanwhile, does not stop it', () => {
    expect(missingUploads([{ ...id, required: false }], [id])).toEqual([]);
    expect(missingUploads([{ ...id, current: 'id.pdf' }], [id])).toEqual([]);
  });
});

describe("V5-167 another company's Workday email is not this job's", () => {
  const job = 'verramobility.wd1.myworkdayjobs.com';
  const cfa = 'https://osv-cfainstitute.wd5.myworkdayjobs.com/careers/login/verify?token=abc123';
  it('a link to another Workday site is refused; this site, or a non-Workday job, is not', () => {
    expect(otherTenantLink(cfa, job)).toBe(true);
    expect(otherTenantLink('https://verramobility.wd1.myworkdayjobs.com/en-US/careers/verify?token=1', job)).toBe(false);
    expect(otherTenantLink(cfa, 'jobs.ashbyhq.com')).toBe(false);
    expect(otherTenantLink('not a url', job)).toBe(false);
  });
  it('extractLink skips it (the email waits for its own job)', () => {
    const mail = { text: 'Verify your account', links: [{ href: cfa, text: 'Verify Account' }] };
    expect(extractLink(mail, job)).toBeNull();
    expect(extractLink(mail, 'osv-cfainstitute.wd5.myworkdayjobs.com')).toBe(cfa);
  });
});
