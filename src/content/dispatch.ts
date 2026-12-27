import { browser } from 'wxt/browser';
import { CancelledError } from '@/lib/providers/types';
import type { BackgroundRequest, ImageResponse, PrepareContextResponse, TranslateResponse } from '@/lib/messages';

type Request<K> = Extract<BackgroundRequest, { type: K }>;
type Check = () => boolean;

// Only an opaque request id crosses back into this document. The DOM and
// the right to read it stay here, including while a retry waits its turn.
const pending = new Map<string, { check: Check; explicit: boolean; page: boolean }>();
let sequence = 0;
const epoch = Date.now().toString(36);

/** Frame positions are available across origins. Recheck the path after
 * the parents reply, since removing a sibling can change an index. */
function framePath(): number[] | null {
  const path: number[] = [];
  for (let child: Window = window; child !== child.top; child = child.parent) {
    if (!child.parent || child === child.parent) return null;
    const outer = child.parent;
    let index = 0;
    while (index < outer.length && outer[index] !== child) index++;
    if (index >= outer.length) return null;
    path.unshift(index);
  }
  return path;
}

export async function frameAllowed(explicit = false, page = false): Promise<boolean> {
  if (!window.top || window === window.top) return true;
  try {
    const path = framePath();
    if (!path?.length) return false;
    const answer = await browser.runtime.sendMessage({ type: 'frameScope', path, explicit, page } satisfies BackgroundRequest);
    return answer === true && framePath()?.join('.') === path.join('.');
  } catch {
    return false;
  }
}

export function childAt(path: number[]): Window | null {
  let owner = window.top;
  for (const index of path.slice(0, -1)) owner = owner?.[index] ?? null;
  return owner === window ? window[path[path.length - 1]!] ?? null : null;
}

export function allowedToSend(id: string): boolean {
  try {
    return pending.get(id)?.check() === true;
  } catch {
    return false;
  }
}

export async function frameAllowsRequest(id: string): Promise<boolean | undefined> {
  // Expiration rejects this request. Only a real scope denial may also
  // retire other translations, including an earlier explicit selection.
  const request = pending.get(id);
  if (!request) return undefined;
  const allowed = await frameAllowed(request.explicit, request.page);
  return pending.get(id) === request ? allowed : undefined;
}

export function sendChecked(message: Request<'translate'>, check: Check, userRequested?: boolean): Promise<TranslateResponse>;
export function sendChecked(message: Request<'prepareContext'>, check: Check): Promise<PrepareContextResponse>;
export function sendChecked(message: Request<'translateImage'>, check: Check): Promise<ImageResponse>;
export async function sendChecked(message: Request<'translate' | 'prepareContext' | 'translateImage'>, check: Check, userRequested = false) {
  const embedded = window.top && window !== window.top;
  const blocked = () => message.type === 'prepareContext'
    ? { status: 'off' as const }
    : { ok: false as const, frameBlocked: true, error: new CancelledError().message };
  // Only a direct request without surrounding material may cross a
  // navigation preference. Reuse that scope for queueing, retries and replies.
  let explicit = false;
  // Whole-page work also needs the top page to still be translating.
  // An independent selection, image, input or pointed paragraph does not.
  const page = !userRequested && (message.type === 'prepareContext' ||
    (message.type === 'translate' && message.scene === 'page'));
  if (embedded && !await frameAllowed(false, page)) {
    if (message.type === 'prepareContext' || (message.type === 'translate' && message.scene !== 'input' && !userRequested) ||
        !await frameAllowed(true)) return blocked();
    explicit = true;
    if (message.type === 'translate') {
      message = { ...message, around: undefined, before: undefined, contextKey: undefined, title: undefined };
    }
  }
  const id = epoch + '-' + ++sequence;
  pending.set(id, { check, explicit, page });
  try {
    const answer = await browser.runtime.sendMessage({ ...message, permit: id });
    // The final in-flight reply may have no following request to detect that
    // the embedding page withdrew permission while the provider was working.
    return embedded && !await frameAllowed(explicit, page) ? blocked() : answer;
  } finally {
    pending.delete(id);
  }
}
