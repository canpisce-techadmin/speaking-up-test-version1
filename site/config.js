// Speaking Up - Test Version 1: settings for the web pages. Both values are public; no secret belongs here.
window.SU_CONFIG = {
  // Site key of the Google reCAPTCHA v2 ("I'm not a robot" checkbox) site.
  RECAPTCHA_SITE_KEY: '',
  // Address of the pass-through function (the Lambda Function URL), without a slash at the end.
  API_BASE: '',
  // Evidence limits shown to the reporter. The function enforces the same limits.
  MAX_FILES: 5,
  MAX_TOTAL_MB: 4,
  ALLOWED_EXT: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'jpg', 'jpeg', 'png', 'txt']
};
