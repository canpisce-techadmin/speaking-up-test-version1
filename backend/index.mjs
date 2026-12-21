// Speaking Up - Test Version 1: pass-through function (AWS Lambda, Node.js 20 or newer).
//
// It stores nothing. Each request is checked, turned into an email and forgotten:
//   POST /verify  { token }                          -> checks the reCAPTCHA answer with Google, returns a short-lived pass
//   POST /submit  { session, ref, branch, pdf, files } -> emails the report PDF (and evidence files) to the branch recipient
//   POST /copy    { session, ref, email, pdf }       -> emails the reporter a copy of the PDF
//
// Environment variables (set them in the Lambda console, never in the web pages):
//   RECAPTCHA_SECRET   required  secret key of the Google reCAPTCHA v2 checkbox site
//   SESSION_SECRET     required  any long random text; signs the pass given after the CAPTCHA
//   SENDER             optional  default vpardeshi@bwek.com (must be verified in Amazon SES)
//   RECIPIENTS         optional  JSON such as {"dpa":"a@x.com","td":"b@x.com"}; overrides the defaults below
//   ALLOWED_ORIGIN     optional  the site address, e.g. https://main.xxxx.amplifyapp.com ; default "*"
//   SES_REGION         optional  region where the SES identity is verified; default is the function's region
//   ENABLE_COPY        optional  "false" switches off "Email me a copy"
import { createHmac, timingSafeEqual } from 'node:crypto';

const DEFAULT_SENDER = 'vpardeshi@bwek.com';
const TEST_RECIPIENT = 'nsingh@bwek.com';
// One entry per report branch. In this first test version every branch goes to the same address.
const BRANCHES = {
  dpa:    { label: 'DPA form',                                to: TEST_RECIPIENT },
  adpa:   { label: 'DPA form while the DPA is away',          to: TEST_RECIPIENT },
  record: { label: 'Record-only report',                      to: TEST_RECIPIENT },
  td:     { label: 'Technical Director form',                 to: TEST_RECIPIENT },
  onbCE:  { label: 'Onboard MLC: Chief Engineer stage',       to: TEST_RECIPIENT },
  onbM:   { label: 'Onboard MLC: Shipmaster stage',           to: TEST_RECIPIENT },
  onbCo:  { label: 'Onboard MLC: Company stage (DPA / ADPA)', to: TEST_RECIPIENT }
};
const SESSION_MINUTES = 120;
const MAX_FILES = 5;
// A Lambda request can carry about 6 MB in total, and files grow by a third when encoded for transport.
// So all evidence files of one report together may be at most 4 MB.
const MAX_EVIDENCE_BYTES = 4 * 1024 * 1024;
const MAX_PDF_BYTES = 1024 * 1024;
const ALLOWED_EXT = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'jpg', 'jpeg', 'png', 'txt'];
const TYPES = { pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', txt: 'text/plain' };

const okMail = (a) => /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(a);
const okRef = (r) => /^SU-\d{4}-[A-Z2-9]{8}$/.test(r);
const safeName = (n) => String(n || 'file').split(/[\\/]/).pop().replace(/[^A-Za-z0-9 ._-]/g, '_').replace(/^\.+/, '_').slice(0, 100);
const fromB64 = (s) => { if (typeof s !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(s)) throw new Error('bad file data'); return Buffer.from(s, 'base64'); };

// ---- pass given after the CAPTCHA (signed, not stored) ----
const sign = (text) => createHmac('sha256', process.env.SESSION_SECRET).update(text).digest('base64url');
const newSession = () => { const exp = Date.now() + SESSION_MINUTES * 60000; return { session: exp + '.' + sign('su1.' + exp), exp }; };
function sessionOk(s) {
  const [exp, sig] = String(s || '').split('.');
  if (!exp || !sig || !/^\d+$/.test(exp) || Number(exp) < Date.now()) return false;
  const a = Buffer.from(sig), b = Buffer.from(sign('su1.' + exp));
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---- Google reCAPTCHA ----
async function captchaOk(token, ip) {
  const form = new URLSearchParams({ secret: process.env.RECAPTCHA_SECRET, response: String(token || '') });
  if (ip) form.set('remoteip', ip);
  const res = await fetch('https://www.google.com/recaptcha/api/siteverify', { method: 'POST', body: form });
  const out = await res.json();
  return out.success === true;
}

// ---- email through Amazon SES ----
let sesClient = null;
async function sendRaw(from, to, raw) {
  if (globalThis.__SES_MOCK) return globalThis.__SES_MOCK(from, to, raw);   // used only by the local test
  const { SESv2Client, SendEmailCommand } = await import('@aws-sdk/client-sesv2');
  sesClient = sesClient || new SESv2Client(process.env.SES_REGION ? { region: process.env.SES_REGION } : {});
  await sesClient.send(new SendEmailCommand({ FromEmailAddress: from, Destination: { ToAddresses: to }, Content: { Raw: { Data: raw } } }));
}
// Builds one email with a plain-text body and attachments.
function buildEmail({ from, to, subject, text, attachments }) {
  const boundary = 'su-' + createHmac('sha256', String(Date.now())).update(subject).digest('hex').slice(0, 24);
  const lines = [
    'From: Speaking Up <' + from + '>', 'To: ' + to.join(', '), 'Subject: ' + subject.replace(/[\r\n]/g, ' '),
    'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="' + boundary + '"', '',
    '--' + boundary, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: 7bit', '', text.replace(/\r?\n/g, '\r\n'), ''
  ];
  for (const a of attachments) {
    lines.push('--' + boundary, 'Content-Type: ' + a.type + '; name="' + a.name + '"', 'Content-Disposition: attachment; filename="' + a.name + '"',
      'Content-Transfer-Encoding: base64', '', a.data.toString('base64').replace(/(.{76})/g, '$1\r\n'), '');
  }
  lines.push('--' + boundary + '--', '');
  return Buffer.from(lines.join('\r\n'));
}

// ---- the three actions ----
async function verify(body, ip) {
  if (!(await captchaOk(body.token, ip))) return [403, { error: 'The CAPTCHA check did not pass. Please try again.' }];
  return [200, newSession()];
}
function recipientsFor(branch) {
  let over = {};
  try { over = process.env.RECIPIENTS ? JSON.parse(process.env.RECIPIENTS) : {}; } catch (e) { over = {}; }
  return String(over[branch] || BRANCHES[branch].to).split(/[,;\s]+/).filter(okMail);
}
async function submit(body) {
  if (!sessionOk(body.session)) return [401, { error: 'Your session has ended. Please confirm the CAPTCHA again.' }];
  if (!okRef(body.ref) || !BRANCHES[body.branch]) return [400, { error: 'The report is incomplete.' }];
  const pdf = fromB64(body.pdf);
  if (pdf.length < 100 || pdf.length > MAX_PDF_BYTES || pdf.subarray(0, 5).toString() !== '%PDF-') return [400, { error: 'The report PDF is missing or not valid.' }];
  const files = Array.isArray(body.files) ? body.files : [];
  if (files.length > MAX_FILES) return [400, { error: 'Only ' + MAX_FILES + ' evidence files can be attached.' }];
  const attachments = [{ name: body.ref + '_full_report.pdf', type: 'application/pdf', data: pdf }];
  let total = 0;
  for (const f of files) {
    const name = safeName(f && f.name); const ext = (name.split('.').pop() || '').toLowerCase();
    if (ALLOWED_EXT.indexOf(ext) < 0) return [400, { error: name + ': this file type is not allowed.' }];
    const data = fromB64(f.data); total += data.length;
    if (total > MAX_EVIDENCE_BYTES) return [413, { error: 'The evidence files are larger than ' + MAX_EVIDENCE_BYTES / 1048576 + ' MB in total.' }];
    attachments.push({ name, type: TYPES[ext], data });
  }
  const to = recipientsFor(body.branch);
  if (!to.length) return [500, { error: 'No recipient address is set for this report.' }];
  const from = process.env.SENDER || DEFAULT_SENDER;
  // The body holds no report details and no reporter identity; everything is in the attached PDF.
  const text = 'A new Speaking Up report has been received for: ' + BRANCHES[body.branch].label + '.\n\n'
    + 'Reference: ' + body.ref + '\n\n'
    + 'The full report is attached as a PDF' + (files.length ? ', with ' + files.length + ' evidence file(s) from the reporter' : '') + '. '
    + 'Open it on a secure device and do not forward it.\n\n'
    + 'This application does not keep a copy of the report or the files. This message was sent automatically. Do not reply.';
  await sendRaw(from, to, buildEmail({ from, to, subject: 'Speaking Up report ' + body.ref, text, attachments }));
  return [200, { ok: true, ref: body.ref, evidence: files.length }];
}
async function copy(body) {
  if (process.env.ENABLE_COPY === 'false') return [403, { error: 'Email copies are switched off.' }];
  if (!sessionOk(body.session)) return [401, { error: 'Your session has ended. Please confirm the CAPTCHA again.' }];
  const addr = String(body.email || '').trim();
  if (!okRef(body.ref) || !okMail(addr)) return [400, { error: 'The request is incomplete.' }];
  const pdf = fromB64(body.pdf);
  if (pdf.length < 100 || pdf.length > MAX_PDF_BYTES || pdf.subarray(0, 5).toString() !== '%PDF-') return [400, { error: 'The report PDF is missing or not valid.' }];
  const from = process.env.SENDER || DEFAULT_SENDER;
  const text = 'A copy of your Speaking Up report is attached as a PDF.\n\nReference: ' + body.ref + '\n\n'
    + 'Your email address was used only to send this message and has not been kept. This message was sent automatically. Do not reply.';
  await sendRaw(from, [addr], buildEmail({ from, to: [addr], subject: 'Your Speaking Up report ' + body.ref, text, attachments: [{ name: body.ref + '_report.pdf', type: 'application/pdf', data: pdf }] }));
  return [200, { ok: true }];
}

// ---- entry point (Lambda Function URL) ----
export const handler = async (event) => {
  const cors = {
    'access-control-allow-origin': process.env.ALLOWED_ORIGIN || '*',
    'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '3600'
  };
  const reply = (status, body) => ({ statusCode: status, headers: Object.assign({ 'content-type': 'application/json', 'cache-control': 'no-store' }, cors), body: JSON.stringify(body) });
  const http = (event.requestContext && event.requestContext.http) || {};
  if (http.method === 'OPTIONS') return { statusCode: 204, headers: cors, body: '' };
  if (http.method !== 'POST') return reply(405, { error: 'Not allowed.' });
  if (!process.env.RECAPTCHA_SECRET || !process.env.SESSION_SECRET) return reply(503, { error: 'The server is not set up yet.' });
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
    const body = JSON.parse(raw || '{}');
    const path = String(event.rawPath || '').replace(/\/+$/, '');
    const [status, out] = path.endsWith('/verify') ? await verify(body, http.sourceIp)
      : path.endsWith('/submit') ? await submit(body)
      : path.endsWith('/copy') ? await copy(body)
      : [404, { error: 'Not found.' }];
    return reply(status, out);
  } catch (e) {
    // Only the error type is logged, never the report content.
    console.error('request failed:', e && e.name, e && e.message);
    return reply(/bad file data|JSON/.test(String(e && e.message)) ? 400 : 502, { error: 'The email could not be sent. Please try again.' });
  }
};
