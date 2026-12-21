// One plain-text mail through Resend's HTTP API, from the configured sender
// (`AUTH_EMAIL_FROM`, else Resend's shared test sender). The caller reads the
// key and judges the response, so each mail keeps its own failure handling.

export const RESEND_EMAILS_URL = 'https://api.resend.com/emails'
export const DEFAULT_EMAIL_FROM = 'Quilltip <onboarding@resend.dev>'

export type PlainEmail = { to: string; subject: string; text: string }

export function postResendEmail(
  key: string,
  email: PlainEmail
): Promise<Response> {
  return fetch(RESEND_EMAILS_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: process.env.AUTH_EMAIL_FROM ?? DEFAULT_EMAIL_FROM,
      to: [email.to],
      subject: email.subject,
      text: email.text,
    }),
  })
}
