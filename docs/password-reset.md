# Password reset by email

How a person who has forgotten their password gets a new one, without anyone
else being involved. (A manager can also give staff a one-time password from
Manager → Staff; that is `staff_reset_password`, see `docs/manager-ops.md`.)

## The steps

1. **Sign in → "Forgot password?"** (`/forgot-password`,
   `src/account/ForgotPasswordPage.tsx`). The person types their email. The page
   always shows the same message, whether or not the account exists.
2. Supabase sends the email "Reset your password". The link works **once**, for
   **one hour**.
3. The link opens **`/reset-password`** (`src/account/ResetPasswordPage.tsx`).
   The person types the new password twice (8 characters or more).
4. An account that has an **authenticator app** must also enter its 6-digit
   code. Supabase refuses a password change on such an account without it, so
   the email alone cannot take the account over.
5. On success every other device signed in to the account is signed out, and
   **Continue** goes to the person's own page (`homeForRole`).

## What the page shows instead of the form

| Situation | Message |
| --- | --- |
| Supabase refused the link (expired, already used) | "This reset link has expired or was already used…" |
| The link was opened in a browser that did not ask for it, or its code was already spent | "This reset link could not be used here…" |
| No link at all, including someone who is simply signed in | "To choose a new password, open the link in the reset email…" |

Each has a **Send a new link** button back to `/forgot-password`.

## Same browser only (as the project is set up now)

The Supabase client uses the PKCE flow (`src/lib/supabase.ts`). When a link is
asked for, the browser keeps a secret; the link can only be finished by the
browser holding it. Asking on the shop computer and opening the email on a
phone does **not** work, and the page says so.

The form is shown only when Supabase itself announces `PASSWORD_RECOVERY` for
the account (noted per tab by `markRecovery` in `src/lib/passwordReset.ts`).
A session that merely exists is not enough: on a shared device a colleague may
still be signed in, and a link that failed must not change *their* password.

### Making the link work on any device

Change the email, not the code. In the Supabase dashboard → Authentication →
Emails → **Reset password**, replace the link's address
`{{ .ConfirmationURL }}` with:

```
{{ .SiteURL }}/reset-password?token_hash={{ .TokenHash }}&type=recovery
```

`/reset-password` already accepts this form (it calls `verifyOtp` itself).
This is not done yet; the template cannot be changed through the connector.

## Limits set in Supabase (not in this repo)

- Built-in mailer, no custom SMTP: **2 emails an hour for the whole project**,
  and 60 seconds between two emails to one address. A real shop needs its own
  SMTP sender.
- Minimum password length in Supabase is 6; the forms ask for 8.
- Leaked-password check is off. No "your password was changed" email is sent.

## Not covered

- A lost authenticator app. The email link does not remove it; that needs an
  admin to delete the factor.
- Staff given a one-time password are not forced to change it at first sign-in.

## Tests

- `src/lib/passwordReset.test.ts`: reading the link, password rules, naming
  Supabase's refusals.
- `src/account/ResetPasswordPage.test.tsx`: every state of the page against a
  stand-in client, with the real `AuthProvider`.
- `src/account/resetLink.test.tsx`: the **real** Supabase client with only the
  network replaced: an accepted link, a spent code, another browser, another
  browser where a colleague is signed in.
