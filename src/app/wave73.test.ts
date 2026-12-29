import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestCanvasImage, takeCanvasImageRequest } from './canvasImage';

// wave73 attack surface: requestCanvasImage's wanted slot had no expiry
// (wave69 uncertain ⑤, registered but never attacked). The page menu opens
// the canvas and leaves the request for it to take on mount; when the
// canvas never mounts (its page unreadable, deleted, or navigation went
// elsewhere first) the request lingered for the whole session, so opening
// that canvas later for an unrelated reason spontaneously saved a PNG.
// A request should only live long enough for the navigation it rode in
// on to mount its canvas (a lazy chunk, so seconds, not frames): thirty
// seconds, after which it is dead and cleared.
describe('wave73 canvasImage request expiry attacks', () => {
  let now = 0;

  beforeEach(() => {
    now = 0;
    vi.stubGlobal('window', new EventTarget());
    vi.spyOn(performance, 'now').mockImplementation(() => now);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('a stale request does not fire on a later unrelated open', () => {
    requestCanvasImage('canvas-a');
    // the canvas never mounted; the user opens it a minute later to edit
    now = 60_000;
    expect(takeCanvasImageRequest('canvas-a')).toBe(false);
  });

  it('an expired request is cleared, not left for the next open', () => {
    requestCanvasImage('canvas-a');
    now = 31_000;
    // another canvas mounting first observes and clears the dead request
    expect(takeCanvasImageRequest('canvas-b')).toBe(false);
    expect(takeCanvasImageRequest('canvas-a')).toBe(false);
  });

  it('pins what already worked: a fresh request fires exactly once', () => {
    requestCanvasImage('canvas-a');
    now = 1_000;
    expect(takeCanvasImageRequest('canvas-a')).toBe(true);
    expect(takeCanvasImageRequest('canvas-a')).toBe(false);
  });

  it('pins what already worked: another canvas cannot steal a fresh request', () => {
    requestCanvasImage('canvas-a');
    now = 100;
    expect(takeCanvasImageRequest('canvas-b')).toBe(false);
    now = 200;
    expect(takeCanvasImageRequest('canvas-a')).toBe(true);
  });

  it('re-requesting refreshes the window, and the boundary is exact', () => {
    requestCanvasImage('canvas-a');
    now = 25_000;
    // the user asks again; the new request gets its own thirty seconds
    requestCanvasImage('canvas-a');
    now = 55_000;
    expect(takeCanvasImageRequest('canvas-a')).toBe(true);
    requestCanvasImage('canvas-a');
    now = 85_001;
    expect(takeCanvasImageRequest('canvas-a')).toBe(false);
  });

  it('a wall-clock jump neither kills a fresh request nor revives a dead one', () => {
    const wall = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    requestCanvasImage('canvas-a');
    // the system clock leaps a day while the canvas is mounting
    wall.mockReturnValue(1_700_000_000_000 + 86_400_000);
    now = 2_000;
    expect(takeCanvasImageRequest('canvas-a')).toBe(true);
    requestCanvasImage('canvas-a');
    wall.mockReturnValue(1_700_000_000_000 - 86_400_000);
    now = 40_000;
    expect(takeCanvasImageRequest('canvas-a')).toBe(false);
  });

  it('a new request after expiry works, and the event still fires', () => {
    const heard = vi.fn();
    (window as unknown as EventTarget).addEventListener('morrow:canvas-image', heard);
    requestCanvasImage('canvas-a');
    now = 60_000;
    // nobody observed the dead request; a fresh ask replaces it outright
    requestCanvasImage('canvas-b');
    expect(heard).toHaveBeenCalledTimes(2);
    now = 61_000;
    expect(takeCanvasImageRequest('canvas-b')).toBe(true);
    expect(takeCanvasImageRequest('canvas-a')).toBe(false);
  });

  it('pins latest-wins: a newer request supersedes an untaken older one', () => {
    // openPage replaces the route, so only the newest page will mount;
    // queueing the older one would only delay the surprise
    requestCanvasImage('canvas-a');
    now = 100;
    requestCanvasImage('canvas-b');
    now = 200;
    expect(takeCanvasImageRequest('canvas-a')).toBe(false);
    expect(takeCanvasImageRequest('canvas-b')).toBe(true);
  });
});
