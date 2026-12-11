import { useMemo } from 'react';
import { VideoTrack, useTracks, useRemoteParticipants, useLocalParticipant, type TrackReference } from '@livekit/components-react';
import { Track, type Room } from 'livekit-client';

interface Props {
  activeSpeakerId?: string | null;
  className?: string;
  /**
   * The connected room, passed explicitly: these hooks resolve their room from
   * useEnsureRoom(options.room) and would otherwise throw "No room provided",
   * because MeetingRoom supplies our own RoomContext rather than the library's.
   */
  room: Room;
}

export default function SpeakerView({ activeSpeakerId, className = '', room }: Props) {
  const remoteParticipants = useRemoteParticipants({ room });
  const { localParticipant } = useLocalParticipant({ room });
  const localId = localParticipant?.identity ?? null;
  const cameraTracks = useTracks([Track.Source.Camera], { room });
  const screenTracks = useTracks([Track.Source.ScreenShare, Track.Source.ScreenShareAudio], { room });

  const trackByParticipant = useMemo(() => {
    const map = new Map<string, TrackReference>();
    for (const t of cameraTracks) {
      // Skip placeholder tracks (no actual publication yet)
      if (!t.publication) continue;
      // Skip muted tracks (camera off) so the tile shows the avatar, not black
      if (t.publication.isMuted) continue;
      if (!map.has(t.participant.identity)) {
        map.set(t.participant.identity, t);
      }
    }
    return map;
  }, [cameraTracks]);

  // Map participant identity -> active screen-share video track
  const screenByParticipant = useMemo(() => {
    const map = new Map<string, TrackReference>();
    for (const t of screenTracks) {
      if (!t.publication) continue;
      // Only the video share (ScreenShareAudio is the mic pick-up track)
      if (t.source !== Track.Source.ScreenShare) continue;
      if (t.publication.isMuted) continue;
      if (!map.has(t.participant.identity)) {
        map.set(t.participant.identity, t);
      }
    }
    return map;
  }, [screenTracks]);

  // Look the clicked id up among EVERYONE, including yourself. The old lookup only
  // searched remote participants, so clicking your own tile found nothing and fell
  // through to remoteParticipants[0] — i.e. someone else's video took the stage.
  const isLocalSpeaker = Boolean(activeSpeakerId && localId && activeSpeakerId === localId);
  const activeParticipant = activeSpeakerId && !isLocalSpeaker
    ? remoteParticipants.find((p) => p.identity === activeSpeakerId)
    : null;

  const speaker = isLocalSpeaker
    ? { identity: localId as string, name: 'You' }
    : activeParticipant || remoteParticipants[0];
  const speakerTrack = speaker ? trackByParticipant.get(speaker.identity) : undefined;

  // Screen share takes over the main stage when someone presents
  const activeShareEntry = [...screenByParticipant.entries()][0];
  const activeShare = activeShareEntry?.[1];
  const presenterName =
    remoteParticipants.find((p) => p.identity === activeShareEntry?.[0])?.name ??
    activeShareEntry?.[0] ??
    '';

  // The filmstrip shows the other people in the call — plus you, unless you are the
  // one on the main stage.
  const strip = [
    ...(localId && localId !== speaker?.identity
      ? [{ identity: localId, name: 'You' }]
      : []),
    ...remoteParticipants.filter((p) => p.identity !== speaker?.identity),
  ];

  return (
    <div className={`flex flex-col h-full gap-2 ${className}`}>
      {/* Main stage: shared screen while presenting, else the active speaker */}
      <div className="flex-1 relative rounded-lg overflow-hidden bg-black border border-border">
        {activeShare ? (
          <>
            <VideoTrack trackRef={activeShare} className="w-full h-full object-contain" />
            <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/80 to-transparent px-4 py-3">
              <span className="text-sm font-medium text-white flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-destructive animate-pulse" />
                {presenterName} is presenting
              </span>
            </div>
          </>
        ) : speaker && speakerTrack ? (
          <VideoTrack trackRef={speakerTrack} className="w-full h-full object-cover" />
        ) : (
          <div className="flex items-center justify-center h-full bg-bg-elevated">
            <div className="text-center">
              <div className="w-16 h-16 rounded-full bg-primary/20 flex items-center justify-center mx-auto mb-2">
                <span className="text-primary text-2xl font-heading font-semibold">
                  {(speaker?.name || '?').charAt(0).toUpperCase()}
                </span>
              </div>
              <p className="text-muted text-sm">{speaker ? speaker.name : 'Waiting for participants…'}</p>
            </div>
          </div>
        )}
        {speaker && (
          <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/70 to-transparent px-4 py-3">
            <span className="text-sm font-medium text-white">{speaker.name}</span>
          </div>
        )}
      </div>

      {/* Filmstrip of other participants */}
      <div className="flex gap-2 overflow-x-auto pb-1">
        {strip.length === 0 && (
          <p className="text-xs text-muted px-2 py-2">No other participants</p>
        )}
        {strip.map((p) => {
          const track = trackByParticipant.get(p.identity);
          return (
            <div key={p.identity} className="w-32 h-20 flex-shrink-0 relative rounded-md overflow-hidden bg-bg-elevated border border-border">
              {track ? (
                <VideoTrack trackRef={track} className="w-full h-full object-cover" />
              ) : (
                <div className="flex items-center justify-center h-full">
                  <div className="w-8 h-8 rounded-full bg-secondary/20 flex items-center justify-center">
                    <span className="text-secondary text-xs font-heading font-semibold">
                      {p.name?.charAt(0).toUpperCase() || '?'}
                    </span>
                  </div>
                </div>
              )}
              <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/70 to-transparent px-2 py-1">
                <span className="text-[10px] text-white truncate block">{p.name || p.identity}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}