import type { ContextResult, PageSample } from './context-service';
import type { CacheStats } from './persistent-cache';
import type { Scene, Settings } from './settings';
import type { EngineTestResult } from './translation-service';
import type { UsageRow } from './usage-log';

/** Content script -> background */
export type BackgroundRequest =
  /** targetLang overrides the configured language for this request only. */
  | {
      type: 'translate';
      texts: string[];
      permit?: string;
      scene: Scene;
      targetLang?: string;
      /** Overrides the engine configured for the scene. */
      engine?: string;
      /** One user-selected destination for this failed page paragraph only. */
      retryEngine?: string;
      contextKey?: string;
      title?: string;
      before?: string[];
      around?: string;
      /** Answer from what is already known and call no provider; the reply says which texts were known. */
      cachedOnly?: boolean;
      /** Names the work this request belongs to, so it can be called off with cancelRequests. */
      job?: string;
      /** The texts that could be translated come back even where others failed; errors says which. */
      partial?: boolean;
      /** Asks again about texts already counted, so what the cache answers is not counted twice. */
      recheck?: boolean;
    }
  /** The text in an image: src is its address, or the image itself as a data: address. */
  | { type: 'translateImage'; src: string; targetLang?: string; engine?: string; job?: string; permit?: string }
  /** Without read, only what is already known of the page is reported and no model is called. */
  | { type: 'prepareContext'; permit?: string; sample: PageSample; read: boolean; job?: string }
  /** The answers to this frame's requests of that job are not wanted: what has not been sent is not sent. */
  | { type: 'cancelRequests'; job: string }
  /** From the top frame, as soon as a page has loaded in the tab. */
  | { type: 'pageOpened' }
  | { type: 'frameInit' }
  | { type: 'frameScope'; path: number[]; explicit: boolean; page: boolean }
  | { type: 'frameScopeChanged' }
  /** From the top frame: something in the tab went fullscreen or left it. Its frames are told. */
  | { type: 'fullscreenChanged'; on: boolean }
  | { type: 'openOptions' }
  /** Every settings write goes through the background; the answer is the settings after it. */
  | { type: 'saveSettings'; patch: Partial<Settings>; withSecrets?: boolean }
  | { type: 'replaceSettings'; settings: unknown }
  | { type: 'getFullSettings' }
  | { type: 'takeBackup'; includeKeys: boolean }
  | { type: 'stateChanged'; state: PageState }
  /** Whether the current selection already shows a translation. */
  | { type: 'selectionState'; translated: boolean }
  /** Popup -> background */
  | { type: 'getTabState'; tabId: number }
  | { type: 'setTabState'; tabId: number; active: boolean }
  /** Puts back every paragraph that was translated by itself. */
  | { type: 'restoreTab'; tabId: number }
  | { type: 'retryFailed'; tabId: number; engine?: string; failureSet?: string }
  /** Options page -> background */
  | { type: 'testEngine'; ref: string }
  | { type: 'listModels'; providerId: string }
  | { type: 'cacheStats' }
  | { type: 'clearCache' }
  /** Every hour counted from that local day on. */
  | { type: 'usageReport'; since: string }
  | { type: 'clearUsage' };

/**
 * known comes with a cachedOnly request: false where a provider would have to be called.
 * errors comes with a partial one where some texts failed: their error, empty for the others.
 */
export type TranslateResponse = {
  ok: true;
  translations: string[];
  known?: boolean[];
  errors?: string[];
  /** These translations are for this display only, not for the page cache. */
  temporary?: boolean[];
} | { ok: false; error: string; frameBlocked?: boolean };
export type ImageResponse = { ok: true; text: string } | { ok: false; error: string; frameBlocked?: boolean };
export type TestResponse = ({ ok: true } & EngineTestResult) | { ok: false; error: string };
export type ModelsResponse = { ok: true; models: string[] } | { ok: false; error: string };
export type CacheStatsResponse = CacheStats;
export type UsageReportResponse = { ok: true; rows: UsageRow[] } | { ok: false; error: string };
export type PrepareContextResponse = ContextResult;

export interface FrameInit {
  active: boolean;
  /** The tab's address: frames apply the rules of the page they sit in. */
  url: string;
  /** Something in the tab is fullscreen right now. */
  fullscreen: boolean;
}

/** Translation progress of a page. */
export interface PageState {
  active: boolean;
  total: number;
  done: number;
  failed: number;
  /** Identifies the displayed failures without sharing their contents. */
  failureSet?: string;
  /** Paragraphs that have a translation to show, whether the whole page is translated or not. */
  translated: number;
  /** Completed translations that can be read without changing the page's layout. */
  separate: number;
  /** Safe category for an embedded document. No provider message crosses frames. */
  numericWarning?: boolean;
  lastError: string;
  context: ContextResult['status'] | 'pending' | 'none';
  contextSummary: string;
  language: string;
  /** Something in the page is fullscreen; nothing on it changes until that ends. */
  fullscreen: boolean;
}

export const IDLE_PAGE_STATE: PageState = {
  active: false,
  total: 0,
  done: 0,
  failed: 0,
  translated: 0,
  separate: 0,
  lastError: '',
  context: 'none',
  contextSummary: '',
  language: '',
  fullscreen: false,
};

export interface ReadingEntry {
  id: number;
  source: string;
  translation: string;
  reason: 'layout' | 'structure';
  lang: string;
}

/** What the page in a tab has cost so far, frames and cards included. */
export interface Usage {
  /** Requests sent to a provider, retries included. */
  requests: number;
  /** Of those, the page read by a model. */
  reads: number;
  /** Texts answered without a request of their own. */
  reused: number;
}

export const NO_USAGE: Usage = { requests: 0, reads: 0, reused: 0 };

export interface TabState extends PageState {
  /** Whether the page can host the content script at all. */
  available: boolean;
  usage?: Usage;
  /** Frame failures support an ordinary retry, never a silent change of provider. */
  frameFailures?: number;
}

/** Background -> content script */
export type ContentRequest =
  | { type: 'checkDispatch'; id: string; topUrl?: string }
  | { type: 'checkChild'; path: number[]; topUrl?: string; explicit: boolean; page: boolean }
  | { type: 'frameScopeChanged'; topUrl?: string }
  /** withLanguage: the page's language is worked out first, if it is not known yet. */
  | { type: 'getState'; withLanguage?: boolean }
  | { type: 'setState'; active: boolean; framesOnly?: boolean }
  /** Back to the page as it was, single translated paragraphs included. */
  | { type: 'restore' }
  /** To frames: whether something elsewhere in the tab is fullscreen. */
  | { type: 'setFullscreen'; on: boolean }
  /** The frame holding the focus says again whether its selection shows a translation. */
  | { type: 'reportSelection' }
  | { type: 'retryFailed'; engine?: string; failureSet?: string }
  /** The menu targets one frame. The shortcut goes to the focused frame. */
  | { type: 'translateSelection'; fromMenu?: boolean }
  /** From the right-click menu on an image, to the frame it was clicked in. */
  | { type: 'translateImage'; src: string };
