import { EventEmitter } from 'node:events';

export interface ShiftStreamEvent {
  seq: number;
  shiftId: string;
  type: 'task_update' | 'shift_update' | 'worker_update' | 'timeline_event' | 'ping';
  payload: unknown;
  timestamp: string;
}

class ShiftEventBus {
  private emitter = new EventEmitter();
  private buffers = new Map<string, ShiftStreamEvent[]>();
  private seqCounter = 0;

  emit(
    shiftId: string,
    type: ShiftStreamEvent['type'],
    payload: unknown,
  ): ShiftStreamEvent {
    const evt: ShiftStreamEvent = {
      seq: ++this.seqCounter,
      shiftId,
      type,
      payload,
      timestamp: new Date().toISOString(),
    };

    const list = this.buffers.get(shiftId) ?? [];
    list.push(evt);
    if (list.length > 200) {
      list.shift();
    }
    this.buffers.set(shiftId, list);
    this.emitter.emit(`shift:${shiftId}`, evt);
    return evt;
  }

  getEventsSince(shiftId: string, lastSeq: number): ShiftStreamEvent[] {
    const list = this.buffers.get(shiftId) ?? [];
    return list.filter((e) => e.seq > lastSeq);
  }

  subscribe(shiftId: string, listener: (evt: ShiftStreamEvent) => void): () => void {
    const channel = `shift:${shiftId}`;
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }
}

export const shiftEventBus = new ShiftEventBus();
