import type { TextureSource } from 'pixi.js';

/**
 * Atlas pages waiting for their GPU upload. A renderer queues each page as its image arrives (`onAtlasPageArrived`) and
 * uploads one per frame (`step`), so the pages go up while the rest still load instead of all in the frame that first
 * draws them. A page unloaded before its turn (destroyed source) is skipped; one already uploaded costs nothing, since
 * the upload is a no-op for a source that is already on the GPU.
 */
export interface PageUploadQueue {
  push(source: TextureSource): void;
  /** Uploads the next live page, if any. Returns whether one was uploaded. */
  step(upload: (source: TextureSource) => void): boolean;
  readonly size: number;
}

export function createPageUploadQueue(): PageUploadQueue {
  const queue: TextureSource[] = [];
  return {
    push(source) {
      if (!queue.includes(source)) queue.push(source);
    },
    step(upload) {
      while (queue.length > 0) {
        const source = queue.shift()!;
        if (source.destroyed) continue;
        upload(source);
        return true;
      }
      return false;
    },
    get size() {
      return queue.length;
    },
  };
}
