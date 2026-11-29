import { EventEmitter } from 'node:events';
import { Injectable } from '@nestjs/common';

/** Case slugs are base62, so this channel name never collides with one. */
const FINISHED = 'case:finished';

/** In-process fan-out of "case changed" notifications, keyed by slug. */
@Injectable()
export class CaseEvents {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(0);
  }

  emit(slug: string): void {
    this.emitter.emit(slug);
  }

  /** Announces that a case reached a terminal status (completed or failed). */
  emitFinished(slug: string): void {
    this.emitter.emit(FINISHED, slug);
  }

  onFinished(listener: (slug: string) => void): () => void {
    this.emitter.on(FINISHED, listener);
    return () => this.emitter.off(FINISHED, listener);
  }

  subscribe(slug: string, listener: () => void): () => void {
    this.emitter.on(slug, listener);
    return () => this.emitter.off(slug, listener);
  }
}
