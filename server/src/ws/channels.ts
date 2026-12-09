import { WebSocket } from 'ws';
import { encode, type ServerMessage } from './messages.js';

interface RoomChannel {
  participants: Map<string, { ws: WebSocket; participantName: string }>;
}

class ChannelManager {
  private rooms = new Map<string, RoomChannel>();

  getOrCreate(roomId: string): RoomChannel {
    let ch = this.rooms.get(roomId);
    if (!ch) {
      ch = { participants: new Map() };
      this.rooms.set(roomId, ch);
    }
    return ch;
  }

  join(roomId: string, participantId: string, participantName: string, ws: WebSocket): void {
    const ch = this.getOrCreate(roomId);
    ch.participants.set(participantId, { ws, participantName });
    this.broadcast(roomId, {
      type: 'participant:joined',
      payload: { id: participantId, name: participantName },
    }, participantId);
  }

  leave(roomId: string, participantId: string): void {
    const ch = this.rooms.get(roomId);
    if (!ch) return;
    ch.participants.delete(participantId);
    if (ch.participants.size === 0) {
      this.rooms.delete(roomId);
    } else {
      this.broadcast(roomId, {
        type: 'participant:left',
        payload: { id: participantId },
      });
    }
  }

  broadcast(roomId: string, msg: ServerMessage, excludeId?: string): number {
    const ch = this.rooms.get(roomId);
    if (!ch) return 0;
    const data = encode(msg);
    let count = 0;
    for (const [pid, entry] of ch.participants) {
      if (pid === excludeId) continue;
      if (entry.ws.readyState === WebSocket.OPEN) {
        entry.ws.send(data);
        count++;
      }
    }
    return count;
  }

  sendTo(roomId: string, participantId: string, msg: ServerMessage): void {
    const ch = this.rooms.get(roomId);
    if (!ch) return;
    const entry = ch.participants.get(participantId);
    if (entry && entry.ws.readyState === WebSocket.OPEN) {
      entry.ws.send(encode(msg));
    }
  }

  getParticipantCount(roomId: string): number {
    const ch = this.rooms.get(roomId);
    return ch ? ch.participants.size : 0;
  }

  /**
   * Live presence, not row count.
   *
   * `participants` rows are identity records: a closed tab or a dropped socket
   * never deletes them, so counting rows made a room report "at capacity" with
   * a fraction of that many people actually connected - and every failed join
   * or refresh added another ghost. Only sockets that are still OPEN count as
   * present.
   */
  getLiveParticipantCount(roomId: string): number {
    const ch = this.rooms.get(roomId);
    if (!ch) return 0;
    let count = 0;
    for (const entry of ch.participants.values()) {
      if (entry.ws.readyState === WebSocket.OPEN) count++;
    }
    return count;
  }

  /** True when this specific participant currently holds an open socket. */
  isLive(roomId: string, participantId: string): boolean {
    const entry = this.rooms.get(roomId)?.participants.get(participantId);
    return entry?.ws.readyState === WebSocket.OPEN;
  }

  getParticipantIds(roomId: string): string[] {
    const ch = this.rooms.get(roomId);
    return ch ? Array.from(ch.participants.keys()) : [];
  }

  getSocket(roomId: string, participantId: string): WebSocket | undefined {
    const ch = this.rooms.get(roomId);
    return ch?.participants.get(participantId)?.ws;
  }

  closeRoom(roomId: string): void {
    const ch = this.rooms.get(roomId);
    if (!ch) return;
    for (const entry of ch.participants.values()) {
      if (entry.ws.readyState === WebSocket.OPEN || entry.ws.readyState === WebSocket.CONNECTING) {
        entry.ws.close(1000, 'Room ended');
      }
    }
    this.rooms.delete(roomId);
  }

  removeFromRoom(roomId: string, participantId: string): void {
    const ch = this.rooms.get(roomId);
    if (!ch) return;
    const entry = ch.participants.get(participantId);
    if (entry && (entry.ws.readyState === WebSocket.OPEN || entry.ws.readyState === WebSocket.CONNECTING)) {
      entry.ws.close(1000, 'Removed from room');
    }
    ch.participants.delete(participantId);
  }

  /**
   * Close a participant's socket with a specific close code.
   *
   * The code is the whole point: the browser client treats a bare drop as
   * flaky wifi and reconnects, so a host kick must arrive as a TERMINAL code
   * (4003 "removed by host") that the client refuses to reconnect after.
   * Also drops the entry from the channel map so later broadcasts skip them.
   */
  closeWith(roomId: string, participantId: string, code: number, reason: string): boolean {
    const ch = this.rooms.get(roomId);
    if (!ch) return false;
    const entry = ch.participants.get(participantId);
    let closed = false;
    if (entry && (entry.ws.readyState === WebSocket.OPEN || entry.ws.readyState === WebSocket.CONNECTING)) {
      try {
        entry.ws.close(code, reason);
        closed = true;
      } catch {
        /* socket already gone */
      }
    }
    ch.participants.delete(participantId);
    return closed;
  }
}

export const channelManager = new ChannelManager();