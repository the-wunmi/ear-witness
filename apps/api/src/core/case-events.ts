import { EventEmitter } from 'node:events';
import { Injectable } from '@nestjs/common';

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

  subscribe(slug: string, listener: () => void): () => void {
    this.emitter.on(slug, listener);
    return () => this.emitter.off(slug, listener);
  }
}
