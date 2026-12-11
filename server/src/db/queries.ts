// Database query layer.
//
// Picks the backend automatically:
//  - If `DATABASE_URL` is set (and USE_MEMORY_DB is not '1'), uses PostgreSQL via pg.
//  - Otherwise uses an in-memory store so the app runs with zero external
//    dependencies (ideal for local preview / dev sandboxes).

// Import the Postgres implementation lazily so the app runs fully in-memory
// (preview / local dev) without the `pg` package being installed.
const USE_MEMORY = !process.env.DATABASE_URL || process.env.USE_MEMORY_DB === '1';

const impl = USE_MEMORY
  ? await import('./memory.js')
  : await import('./pgQueries.js');

// ─── Users (accounts, Clerk) ──────────────────────────
// Present in BOTH layers on purpose: `USE_MEMORY_DB=1` (the local dev default)
// loads the in-memory store, so an accounts helper implemented only for
// Postgres would work in production and silently do nothing locally — the
// dev/prod divergence that hid two earlier bugs in this project.

export const upsertUserByClerkId = impl.upsertUserByClerkId;
export const getUserByClerkId = impl.getUserByClerkId;
export const getUserById = impl.getUserById;
export const hasPointAward = impl.hasPointAward;
export const recordPointAward = impl.recordPointAward;
export const listPointAwards = impl.listPointAwards;
export const getUserStats = impl.getUserStats;

// ─── Rooms ──────────────────────────────────────────────────

export const createRoom = impl.createRoom;
export const getRoomById = impl.getRoomById;
export const listRoomsByOwner = impl.listRoomsByOwner;
export const updateRoom = impl.updateRoom;
export const setRoomHost = impl.setRoomHost;

// ─── Participants ───────────────────────────────────────────

export const addParticipant = impl.addParticipant;
export const updateParticipantAttendance = impl.updateParticipantAttendance;
export const getParticipantsByRoom = impl.getParticipantsByRoom;
export const getParticipantByRoomAndUser = impl.getParticipantByRoomAndUser;
export const getParticipantById = impl.getParticipantById;
export const removeParticipant = impl.removeParticipant;
export const banParticipant = impl.banParticipant;
export const isBannedFromRoom = impl.isBannedFromRoom;
export const promoteToHost = impl.promoteToHost;
export const getFirstParticipant = impl.getFirstParticipant;
export const updateParticipantMuted = impl.updateParticipantMuted;
export const updateParticipantCamera = impl.updateParticipantCamera;
export const updateParticipantMicAllowed = impl.updateParticipantMicAllowed;

// ─── Chat ───────────────────────────────────────────────────

export const saveChatMessage = impl.saveChatMessage;
export const getChatMessages = impl.getChatMessages;

// ─── Transcript ─────────────────────────────────────────────

export const saveTranscriptEvent = impl.saveTranscriptEvent;
export const getTranscriptEvents = impl.getTranscriptEvents;
export const applyTranscriptCorrection = impl.applyTranscriptCorrection;
export const deleteTranscriptEvents = impl.deleteTranscriptEvents;

// ─── Presence Sessions (attendance) ─────────────────────────
// One row per continuous stretch of presence. Attendance is the total time a
// person was in the call, so these are DERIVED from session rows and never
// from `participants` rows (which outlive the connection).

export const openParticipantSession = impl.openParticipantSession;
export const touchParticipantSession = impl.touchParticipantSession;
export const closeParticipantSession = impl.closeParticipantSession;
export const closeStaleParticipantSessions = impl.closeStaleParticipantSessions;
export const getRoomAttendance = impl.getRoomAttendance;

// ─── Abandoned-room cleanup ─────────────────────────────────

export const cleanupAbandonedRooms = impl.cleanupAbandonedRooms;

// ─── Game Rounds ────────────────────────────────────────────

export const createGameRound = impl.createGameRound;
export const getGameRounds = impl.getGameRounds;
export const updateGameRound = impl.updateGameRound;

// ─── Game Submissions ───────────────────────────────────────

export const saveGameSubmission = impl.saveGameSubmission;
export const getGameSubmissions = impl.getGameSubmissions;

// ─── Room Recordings ────────────────────────────────────────

export const saveRoomRecording = impl.saveRoomRecording;
export const getRoomRecordings = impl.getRoomRecordings;

// ─── Recap ──────────────────────────────────────────────────

export const getRecap = impl.getRecap;
export const pingDb = impl.pingDb;
export type RecapData = import('./recapSummary.js').RecapData;
export type RoomRecording = import('./recapSummary.js').RoomRecording;
