// Pricing page.
//
// Deliberately short and honest. MeetPlay has no billing system wired up yet,
// so inventing tiers with "$X per seat" would be a lie a visitor could catch by
// reading the sign-up flow. Instead: what is free today, what is coming, and
// what the limits are.

import DocsShell, { Section, CodeBlock } from './DocsShell';

export default function PricingPage() {
  return (
    <DocsShell
      title="Pricing"
      subtitle="MeetPlay is free while it is in development. No card, no trial timer, no seat count."
    >
      <Section title="Free">
        <p>
          Every feature currently in the product is free and unrestricted: creating rooms, joining
          by link, live captions, the in-meeting games, recaps, and recording playback for rooms
          where recording was enabled.
        </p>
        <p>
          Accounts are free too, and optional. An account only links the rooms you create to you.
        </p>
      </Section>

      <Section title="Limits that apply">
        <p>
          These are technical limits, not paywalls, and they apply to everyone equally:
        </p>
        <CodeBlock>{`Rooms close when the last participant leaves
Removed participants cannot rejoin that room
Recording is audio-first; video capture is per-room
Rooms idle for 24h are purged automatically`}</CodeBlock>
      </Section>

      <Section title="What paid plans would cover">
        <p>
          If pricing is introduced later, it will follow the costs that actually scale: media relay
          minutes, speech transcription minutes, recording storage, and longer transcript history.
          Anything flat like "create a room" or "join a call" stays free.
        </p>
        <p>
          Nothing is charged today, and no payment details are collected anywhere in this
          application. If that changes, existing accounts will be told before anything is billed.
        </p>
      </Section>

      <Section title="Questions">
        <p>
          If you need MeetPlay for a team, a classroom, or something with more rooms than the current
          limits allow, reach out before it becomes a problem — the limits are soft and can be raised
          per deployment.
        </p>
      </Section>
    </DocsShell>
  );
}
