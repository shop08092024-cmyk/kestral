import { registerIndicators } from './indicators';
import { registerOverlays } from './overlays';

let done = false;

/** Registers custom overlays + indicators once (idempotent). */
export function registerAll() {
  if (done) return;
  done = true;
  registerOverlays();
  registerIndicators();
}
