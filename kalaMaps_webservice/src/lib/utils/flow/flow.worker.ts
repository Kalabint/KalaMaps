/** The Flow view's worker: engine.ts behind the worker's messages. */
import { createEngine, type ToWorker } from './engine';

const engine = createEngine((message, transfer = []) => self.postMessage(message, { transfer }));
self.onmessage = (event: MessageEvent<ToWorker>) => engine.handle(event.data);
