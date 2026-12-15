// "How it works" — the product explained in plain language.
//
// Shape follows the DeepSeek API-docs inspiration the user asked for: a short
// orientation first, then concrete sections with real request/response shapes
// rather than marketing prose. Someone should be able to read this page and
// know exactly what happens to their data.

import DocsShell, { Section, CodeBlock } from './DocsShell';

export default function AboutPage() {
  return (
    <DocsShell
      title="How MeetPlay works"
      subtitle="A video room with live captions and games, in one click. No install, no account required."
    >
      <Section title="What MeetPlay is">
        <p>
          A video-conferencing web app that turns the live transcript into opt-in mini-games, so
          people have a genuine reason to listen. Captions stream while you talk, and the words
          people actually say become the material for rounds that are time-boxed and never block
          the video.
        </p>
        <p>
          The games live in a collapsible side panel and are off until the host turns them on.
          Rooms are created from a link, joined with a display name, and end when the last person
          leaves.
        </p>
        <p>
          The design constraint held throughout: every game is a byproduct of paying attention,
          never a distraction. Anything that pulled focus from the conversation got cut or
          redesigned.
        </p>
      </Section>

      <Section title="The games">
        <p>Six, all generated from this meeting's transcript:</p>
        <ul className="space-y-2 mt-2 list-none pl-0">
          <li>
            <strong className="text-foreground">Who Said That?</strong> — a quote from the meeting,
            guess the speaker.
          </li>
          <li>
            <strong className="text-foreground">Meeting Scrabble</strong> — spell real meeting words
            from scrambled letter tiles.
          </li>
          <li>
            <strong className="text-foreground">Word Count Bet</strong> — bet on how many times a
            word gets said before time runs out.
          </li>
          <li>
            <strong className="text-foreground">Flash WCB</strong> — quick-fire automatic bets, the
            only game that starts on its own.
          </li>
          <li>
            <strong className="text-foreground">Member Word Bets</strong> — anyone can open a bet
            mid-meeting.
          </li>
          <li>
            <strong className="text-foreground">Buzzword Bingo</strong> — mark your card as
            buzzwords get said.
          </li>
        </ul>
      </Section>

      <Section title="What makes it different">
        <p>
          <strong className="text-foreground">The games read the live transcript.</strong> Not a
          post-meeting summary — the rounds use what was said minutes ago, which is the only moment
          it can still change the room.
        </p>
        <p>
          <strong className="text-foreground">Every caption knows who said it.</strong> Captions
          carry a speaker id plus a per-turn confidence score. Low-confidence lines are dimmed in
          the overlay and filtered out of the games and recap, so a bad transcript doesn't turn
          into a bad round.
        </p>
        <p>
          <strong className="text-foreground">Six games, one panel.</strong> They share the same
          side panel, leaderboard and scoring, and none of them take over the video. You can
          ignore the panel for the whole meeting and lose nothing.
        </p>
        <p>
          <strong className="text-foreground">Transcript work, not just a recording.</strong> When
          the meeting ends you get a recap: quiz, leaderboard, speaker stats, and the full
          searchable transcript with one-click download. No scrubbing through a two-hour video.
        </p>
        <p>
          <strong className="text-foreground">Privacy first.</strong> Transcription is opt-in per
          meeting behind a consent banner, transcripts are deleted when the meeting ends, rooms are
          private by default, and recordings sit in a private bucket behind short-lived signed
          links.
        </p>
        <p>
          <strong className="text-foreground">Degrades instead of breaking.</strong> If media is
          unavailable, the meeting continues in text mode — chat, captions and games still work.
        </p>
        <p>
          <strong className="text-foreground">Nothing to install, nothing to hold.</strong> Join by
          link with a display name, no account needed. Rooms close when the last person leaves and
          idle rooms are purged.
        </p>
      </Section>

      <Section title="Start a room">
        <p>
          Open the landing page, optionally name the room, and press Create room. You get a link
          you can paste anywhere. Anyone with the link joins by typing a display name — no account,
          no email, no download.
        </p>
        <p>
          Rooms close themselves when the last person leaves, so nothing is left running in the
          background and there is no list of empty rooms to clean up.
        </p>
      </Section>

      <Section title="Video and audio">
        <p>
          Media is relayed through LiveKit. Your camera and microphone stream goes to the relay, not
          directly to other participants, which keeps calls stable behind restrictive networks. The
          browser is asked for camera and microphone permission when you enter the room.
        </p>
      </Section>

      <Section title="Live captions">
        <p>
          Speech is transcribed while people talk. The browser captures audio, converts it to PCM16,
          and streams it over a WebSocket to the MeetPlay server, which proxies it to the speech
          service. That proxy exists so your speech provider key is never shipped to the browser.
        </p>
        <CodeBlock>{`browser mic -> PCM16 -> WS /api/stt -> server -> speech provider
                                  |
                                  +-> { speakerId, text, isFinal, timestamp }`}</CodeBlock>
        <p>
          Each caption carries a speaker id, so the transcript knows who said what rather than
          producing one undifferentiated wall of text.
        </p>
      </Section>

      <Section title="Games from the conversation">
        <p>
          Captions feed a small set of games that use what was actually said in the meeting — a
          "who said that" quiz, a word-count bet, and a Scrabble-style round. Games read the live
          transcript, so they are different every meeting.
        </p>
      </Section>

      <Section title="Recording and recap">
        <p>
          When recording is enabled, the room is captured through LiveKit Egress and stored in a
          private bucket. Playback links are short-lived and signed — the bucket is never public.
          When the meeting ends, a recap page summarises what was discussed.
        </p>
      </Section>

      <Section title="Accounts are optional">
        <p>
          You can use everything as a guest. Creating an account only links the rooms you create to
          you, so you can find them again. Sign-in never gates joining or creating a room.
        </p>
        <p>
          Once signed in, the app tells the server who you are so your rooms are attributed
          correctly:
        </p>
        <CodeBlock>{`POST /api/me        -> creates or refreshes your local user row
GET  /api/me        -> read-only identity check (never writes)`}</CodeBlock>
      </Section>

      <Section title="Host controls">
        <p>
          The person who created a room is the host. The host can remove a participant, which ends
          that participant's media and socket immediately. A removed participant cannot rejoin the
          same room; the block lasts as long as the room does, and disappears with it.
        </p>
      </Section>

      <Section title="What we store">
        <p>
          Room metadata (name, timestamps) and, for signed-in users, the link between your account
          and your rooms. Captions and recaps are tied to the meeting. Nothing is sold, and no
          advertising trackers are loaded on these pages.
        </p>
        <p>
          We keep a record of each call for our own statistics: who was in it, when, for how long,
          and whether captions, games, chat or recording were used. It never includes anything that
          was said. If you send us feedback about a call, we keep it together with your name.
        </p>
      </Section>
    </DocsShell>
  );
}
