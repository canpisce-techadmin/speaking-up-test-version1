# Speaking Up - Test Version 1 (pass-through)

A storage-free version of Speaking Up. A reporter passes a CAPTCHA, fills in the form, and the report PDF (with any evidence files) is emailed to the recipient. Nothing is saved: there is no database and no file storage.

| File | What it is |
| --- | --- |
| `index.html` | Landing page, styled like the ITSM login page, with the Google reCAPTCHA v2 "I'm not a robot" checkbox |
| `app.html` | The application (the original `index.html` of this folder, with sending switched on) |
| `config.js` | The two public settings the pages need: reCAPTCHA site key and the function address |
| `logo.png` | BW Epic Kosan logo used on the landing page |
| `backend/index.mjs` | The server-side function (AWS Lambda). Checks the CAPTCHA, sends the email through Amazon SES, keeps nothing |

## Why there is a server-side function

A web page alone cannot send email or truly check a CAPTCHA: both need a secret key, and anything in a web page is visible to everyone. The function holds those secrets. It writes nothing to disk or to any database; it only logs the type of an error if one happens, never report content.

## What is fixed in this version

- Every report branch is emailed to `nsingh@bwek.com`, from `vpardeshi@bwek.com`. Both are at the top of `backend/index.mjs` and can be overridden with the `SENDER` and `RECIPIENTS` settings.
- Track my report, the Administrator page and the Case desk are hidden, because they need stored data.
- Evidence: up to 5 files, **4 MB in total** (PDF, Word, Excel, JPG, PNG, TXT). A single Lambda request cannot carry more than about 6 MB, and files grow by a third in transport, so 10 MB per file is not possible without temporary storage.

## Set-up

Do these in order. Type secret values only into the AWS and Google consoles, never into `config.js`.

### 1. Google reCAPTCHA keys
1. Open https://www.google.com/recaptcha/admin/create and sign in.
2. Choose reCAPTCHA v2, "I'm not a robot" Checkbox.
3. Add the domain the site will run on (the Amplify address from step 5, added afterwards, and `localhost` for local tries).
4. Note the **site key** (public) and the **secret key** (private).

### 2. Amazon SES (email)
1. In the AWS console, open Amazon SES in the region you will use.
2. Under Identities, create an identity for `vpardeshi@bwek.com`. Vinay receives an email and must click the link in it.
3. A new SES account is in "sandbox": it can send only to verified addresses. Either verify `nsingh@bwek.com` the same way, or request production access. In sandbox, "Email me a copy" works only for verified addresses.

### 3. The function (AWS Lambda)
1. Lambda > Create function > Author from scratch. Name `speaking-up-test1`, runtime Node.js 22.x (or 20.x).
2. In the code editor, replace the contents of `index.mjs` with `backend/index.mjs` from this folder and click Deploy.
3. Configuration > General configuration: timeout 30 seconds, memory 512 MB.
4. Configuration > Environment variables, add:
   - `RECAPTCHA_SECRET` = the reCAPTCHA secret key
   - `SESSION_SECRET` = any long random text
   - `ALLOWED_ORIGIN` = the site address from step 5 (add it after step 5)
   - `SES_REGION` = the SES region, only if it differs from the function's region
5. Configuration > Permissions: open the execution role and add a policy allowing `ses:SendEmail` and `ses:SendRawEmail`.
6. Configuration > Function URL > Create: auth type NONE. Leave the CORS option off (the function sets those headers itself). Copy the Function URL.

### 4. config.js
Open `config.js` and fill in `RECAPTCHA_SITE_KEY` (the site key) and `API_BASE` (the Function URL, without the final slash).

### 5. AWS Amplify Hosting
1. Make a zip containing only `index.html`, `app.html`, `config.js` and `logo.png` (not the `backend` folder).
2. AWS Amplify > Create new app > Deploy without Git, and upload the zip.
3. Copy the site address Amplify shows. Add it to the reCAPTCHA domains (step 1.3) and set it as `ALLOWED_ORIGIN` on the function (step 3.4).

### 6. Try it
Open the Amplify address, tick the checkbox, submit a test report, and check the `nsingh@bwek.com` inbox.

## Things to know

- **The CAPTCHA is a human check, not a login.** Anyone who passes it can submit a report.
- **"Email me a copy" sends from `vpardeshi@bwek.com` to whatever address the reporter types.** To switch it off, set `ENABLE_COPY` = `false` on the function.
- **A report exists only in the recipient's inbox** and in any PDF the reporter saved. If the email fails, the reporter sees an error and nothing is sent or kept.
- The landing page's ship photo is loaded from the ITSM site; if it cannot be loaded, a blue background shows.
