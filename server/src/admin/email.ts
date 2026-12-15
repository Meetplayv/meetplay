// Emails to staff: invitations and password links. Nothing here mails customers.
//
// Sent through Clerk, which already handles customer accounts, so there is no
// second email provider to set up. Clerk's send endpoint is EXPERIMENTAL: that
// is why @clerk/backend is pinned to an exact version in package.json. Check
// the changelog before upgrading it. Email is optional: callers fall back to a
// temporary password when it is unavailable.
import { createClerkClient } from '@clerk/backend';

/**
 * Where links in emails point. Only ever from configuration: building it from
 * the request's Host header would let an attacker trigger a reset email whose
 * link delivers the victim's token to the attacker's own domain.
 */
function appUrl(): string | null {
  const explicit = process.env.APP_URL?.trim().replace(/\/+$/, '');
  if (explicit) return explicit;
  const railway = process.env.RAILWAY_PUBLIC_DOMAIN?.trim();
  return railway ? `https://${railway}` : null;
}

export function emailConfigured(): boolean {
  return Boolean(process.env.CLERK_SECRET_KEY?.trim() && process.env.EMAIL_FROM?.trim() && appUrl());
}

let client: ReturnType<typeof createClerkClient> | null = null;
const clerk = () =>
  (client ??= createClerkClient({
    secretKey: process.env.CLERK_SECRET_KEY!.trim(),
    // Only for scripts/verify-admin.mjs, which plays Clerk itself.
    ...(process.env.CLERK_API_URL ? { apiUrl: process.env.CLERK_API_URL } : {}),
  }));

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

interface Mail {
  to: string;
  subject: string;
  lines: string[];
  button: string;
  link: string;
}

/** True when the provider accepted the message. Never throws. */
async function send({ to, subject, lines, button, link }: Mail): Promise<boolean> {
  const html =
    `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1a1f2e;max-width:480px">` +
    lines.map((l) => `<p>${escapeHtml(l)}</p>`).join('') +
    `<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#2a6fc9;color:#fff;text-decoration:none">${escapeHtml(button)}</a></p>` +
    `<p style="color:#667;font-size:13px">If the button does not work, copy this address into your browser:<br>${escapeHtml(link)}</p></div>`;
  try {
    await clerk().emails.create({
      // EMAIL_FROM's domain must be the one verified for sending in Clerk.
      from: { address: process.env.EMAIL_FROM!.trim(), name: 'MeetPlay' },
      to: { address: to },
      subject,
      html,
      text: [...lines, link].join('\n\n'),
    });
    return true;
  } catch (e) {
    // Clerk's reason (unverified domain, bad key) is what an operator needs.
    // The link itself must never be logged.
    const err = e as { status?: number; errors?: { message?: string }[]; message?: string };
    const reason = err.errors?.map((x) => x.message).join('; ') || err.message || String(e);
    console.error(`[email] Clerk refused${err.status ? ` (${err.status})` : ''}: ${reason.slice(0, 300)}`);
    return false;
  }
}

// The token sits after the '#', which browsers never send to a server, so it
// stays out of access logs and Referer headers.
const passwordLink = (token: string) => `${appUrl()}/#/admin/set-password?token=${token}`;

export function sendInvite(to: string, name: string, role: string, token: string): Promise<boolean> {
  return send({
    to,
    subject: 'You have been added to MeetPlay administration',
    lines: [
      `Hello ${name},`,
      `You now have ${role} access to MeetPlay administration. Choose a password to get started. The link works once and expires in 3 days.`,
    ],
    button: 'Choose your password',
    link: passwordLink(token),
  });
}

export function sendPasswordReset(to: string, name: string, token: string): Promise<boolean> {
  return send({
    to,
    subject: 'Reset your MeetPlay administration password',
    lines: [
      `Hello ${name},`,
      'Use this link to choose a new password. It works once and expires in 1 hour.',
      'If you did not ask for this, you can ignore this email. Your password has not changed.',
    ],
    button: 'Choose a new password',
    link: passwordLink(token),
  });
}
