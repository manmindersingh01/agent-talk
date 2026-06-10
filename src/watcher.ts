import { currentHead } from './state.js';

export interface Watcher {
  stop(): void;
}

export async function watchCommits(
  repoDir: string,
  onCommit: (head: string) => Promise<void>,
  opts?: { intervalMs?: number; onError?: (err: unknown) => void },
): Promise<Watcher> {
  const intervalMs = opts?.intervalMs ?? 2000;
  const onError = opts?.onError ?? (() => undefined);

  // Record lastSeen BEFORE returning so pre-existing HEAD never fires.
  let lastSeen = await currentHead(repoDir);

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  // inFlight: whether an onCommit invocation is currently running.
  // pendingHead: the latest HEAD seen while an invocation was in flight.
  // If non-null when the invocation finishes, fire another invocation for it
  // (all intermediate SHAs between lastSeen and pendingHead are collapsed).
  let inFlight = false;
  let pendingHead: string | null = null;

  async function dispatch(head: string): Promise<void> {
    // Mark the new HEAD as delivered before awaiting user code, so that
    // concurrent polls see the correct lastSeen.
    lastSeen = head;
    inFlight = true;
    try {
      await onCommit(head);
    } catch (err) {
      onError(err);
    } finally {
      inFlight = false;
      // If a new HEAD arrived while we were running, fire for it now — unless stopped.
      const next = pendingHead;
      pendingHead = null;
      if (!stopped && next !== null && next !== lastSeen) {
        void dispatch(next);
      }
    }
  }

  function scheduleNext(): void {
    if (stopped) return;
    timer = setTimeout(() => {
      void poll();
    }, intervalMs);
    // Unref so the timer doesn't keep the process alive if nothing else is running.
    timer.unref();
  }

  async function poll(): Promise<void> {
    if (stopped) return;

    let head: string;
    try {
      head = await currentHead(repoDir);
    } catch (err) {
      onError(err);
      scheduleNext();
      return;
    }

    // stop() may have been called while we awaited currentHead — never fire after stop.
    if (stopped) return;

    if (head !== lastSeen) {
      if (inFlight) {
        // Collapse: remember the latest pending HEAD; don't queue every intermediate SHA.
        pendingHead = head;
      } else {
        void dispatch(head);
      }
    }

    scheduleNext();
  }

  // Kick off the first poll.
  scheduleNext();

  return {
    stop(): void {
      stopped = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}
