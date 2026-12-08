# Supabase Auth email templates

Supabase Auth sends these emails itself (through Resend's SMTP; see Authentication > Emails > SMTP Settings). They live in the Supabase dashboard, not in the database, so a merge does not apply them. Paste a changed template into the dashboard by hand.

| File | Dashboard template | Subject |
|---|---|---|
| `confirm-signup.html` | Authentication > Emails > Confirm sign up | Your Phaseo confirmation code |

`confirm-signup.html` shows the 6-digit code (`{{ .Token }}`) that the sign-in dialog's "Check your email" step asks for, and keeps the link (`{{ .ConfirmationURL }}`) as a fallback that only works on the device that signed up. The code is not in the subject, so it stays off lock screens and inbox previews.

The logo is `apps/web/public/email/phaseo-wordmark.png` (served at `https://phaseo.app/email/phaseo-wordmark.png`): a PNG, because most email apps don't show SVG, on solid white so it stays readable when an email app darkens the message. It is the mobile app's wordmark (`apps/mobile/assets/phaseo-wordmark-dark.png`), trimmed to 268x56 for 134x28 display. Deploy the web app before pasting a template that uses it.
