/** Who wants to know when a graphics device is gone. */
const waiting = new WeakMap<Pick<GPUDevice, "lost">, Set<() => void>>();

/**
 * Calls `tell` once the device is taken away, unless the returned function was
 * called before. The device stays for as long as the page is open, and a
 * promise never lets go of what waits for it, so all maps share one wait.
 */
export function onLoss(device: Pick<GPUDevice, "lost">, tell: () => void): () => void {
  const listeners = waiting.get(device) ?? new Set();
  if (!waiting.has(device)) {
    waiting.set(device, listeners);
    void device.lost.then(() => {
      waiting.delete(device);
      for (const listener of listeners) listener();
    });
  }
  listeners.add(tell);
  return () => listeners.delete(tell);
}
