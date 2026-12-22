import { describe, expect, it } from 'vitest';
import { decodeEntities } from '../src/lib/providers/entities';
import { parseLlmReply } from '../src/lib/providers/llm';
import { chatCompletionsUrl, modelsUrl } from '../src/lib/providers/openai';
import { canonicalJson, FREE_POOL, normalizeHost, siteMatches } from '../src/lib/settings';
import { hasOwnScript, isControlLabel, isTranslatableText, sameText, scriptLanguage, scriptVerdict } from '../src/lib/text-filter';
import { chunkTexts } from '../src/lib/translation-service';

describe('entities', () => {
  it('decodes numeric and named entities', () => {
    expect(decodeEntities('&AMP;&LT;&Amp;')).toBe('&<&Amp;');
    expect(decodeEntities('&#39;x&#x27; &quot;&amp;&lt;&nbsp;&unknown;')).toBe('\'x\' "&< &unknown;');
  });
});

describe('LLM reply parsing', () => {
  it('accepts fenced and thinking-prefixed arrays', () => {
    expect(parseLlmReply('<think>hm</think>```json\n["一","二"]\n```', 2)).toEqual(['一', '二']);
  });

  it('rejects a reply with the wrong item count', () => {
    expect(parseLlmReply('["一"]', 2)).toBeNull();
  });

  it('takes nothing but an array for a translation, even for a single item', () => {
    expect(parseLlmReply('["你好"]', 1)).toEqual(['你好']);
    expect(parseLlmReply('你好', 1)).toBeNull();
    expect(parseLlmReply('Sure! Here is the translation:\n你好，世界', 1)).toBeNull();
    expect(parseLlmReply("I'm sorry, but I can't help with that request.", 1)).toBeNull();
    // An array quoted inside an apology is not the answer either.
    expect(parseLlmReply('Sorry. A valid reply would look like ["translation"].', 1)).toBeNull();
    expect(parseLlmReply('```json\n["你好"]\n```', 1)).toEqual(['你好']);
  });

  it('lets words around the array pass when several items come back in the right number', () => {
    expect(parseLlmReply('Here are the translations:\n["一","二"]', 2)).toEqual(['一', '二']);
  });

  it('builds the completions url', () => {
    expect(chatCompletionsUrl('https://api.deepseek.com/v1/')).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(chatCompletionsUrl('https://x.test/v1/chat/completions')).toBe('https://x.test/v1/chat/completions');
    expect(modelsUrl('https://x.test/v1/chat/completions')).toBe('https://x.test/v1/models');
  });
});

describe('site matching', () => {
  it('matches a domain and its subdomains only', () => {
    expect(siteMatches('www.x.com', ['x.com'])).toBe(true);
    expect(siteMatches('mobile.x.com', ['https://x.com/home'])).toBe(true);
    expect(siteMatches('notx.com', ['x.com'])).toBe(false);
    expect(normalizeHost('*.Example.com')).toBe('example.com');
  });
});

describe('text filters', () => {
  it('keeps compound control labels separate from the general prose filter', () => {
    for (const label of ['Yes/No', 'On/Off', 'SIGN-IN', 'auto-save', '7-day', '24-hours']) {
      expect(isControlLabel(label)).toBe(true);
      expect(isTranslatableText(label)).toBe(false);
    }
    for (const other of ['API/URL', 'wxt-dev', 'src/main.ts', 'auto-changelog', 'log-symbols', '341 B/s', 'sha-256']) {
      expect(isControlLabel(other)).toBe(false);
    }
  });

  it('skips handles, links and numbers but keeps prose', () => {
    expect(isTranslatableText('@elonmusk')).toBe(false);
    expect(isTranslatableText('https://example.com/a')).toBe(false);
    expect(isTranslatableText('12,345 · 3h')).toBe(false);
    expect(isTranslatableText('5 kg · 12 km/h · 300 mm')).toBe(false);
    expect(isTranslatableText('Wait 5 min')).toBe(true);
    expect(isTranslatableText('wxt-dev')).toBe(false);
    expect(isTranslatableText('.github')).toBe(false);
    expect(isTranslatableText('src/main.ts')).toBe(false);
    expect(isTranslatableText('Hello world')).toBe(true);
    expect(isTranslatableText('Home')).toBe(true);
    expect(isTranslatableText('Well-known issues')).toBe(true);
  });

  it('leaves a number with its unit alone', () => {
    for (const reading of [
      '341 B/s', '1.4 KiB/s', '0 B/s', '-11.5 MiB', '↑1.4 KiB ↓3 B', '7.5 GiB / 24 GiB', '12ms', '143 ms', '100 Mbps',
      '512 kbit/s', '3.2 GHz', '65 W · 4000 mAh', '21 °C', '1920 px', '60 fps', '5 µs',
    ]) {
      expect(isTranslatableText(reading), reading).toBe(false);
    }
    for (const words of [
      '5 days left', '12 min', '16 GB RAM', '3 Bedrooms', 'Download 5 MB', '2 items', 'MB per second', '24 小时流量',
      'Top 10 stories', '5 stars', 'Section 2 B', '90s music', '3 MS patients', 'DNS · Cloudflare',
    ]) {
      expect(isTranslatableText(words), words).toBe(true);
    }
  });

  it('judges the target language by script', () => {
    expect(scriptVerdict('这是一段中文内容', 'zh-CN')).toBe('target');
    expect(scriptVerdict('这个软件可以翻译网页', 'zh-TW')).toBe('foreign');
    expect(scriptVerdict('這個軟體可以翻譯網頁', 'zh-TW')).toBe('target');
    expect(scriptVerdict('這個軟體可以翻譯網頁', 'zh-CN')).toBe('target');
    expect(scriptVerdict('今天天氣很好', 'zh-TW')).toBe('target');
    expect(scriptVerdict('این صفحه را به زبان دیگری ترجمه کنید', 'ar')).toBe('foreign');
    expect(scriptVerdict('ترجم هذه الصفحة إلى لغة أخرى', 'ar')).toBe('target');
    expect(scriptVerdict('これは日本語の文章です', 'zh-CN')).toBe('foreign');
    expect(scriptVerdict('This is English', 'zh-CN')).toBe('foreign');
    expect(scriptVerdict('This is English', 'en')).toBe('unknown');
    expect(scriptVerdict('这是中文', 'en')).toBe('foreign');
  });

  it('leaves text that mixes the target script with foreign terms to a detector', () => {
    // A Latin word weighs as many letters as a clause of Chinese; letters alone called these foreign.
    expect(scriptVerdict('使用 TypeScript 和 React 开发 Chrome extension 的 content script', 'zh-CN')).toBe('unknown');
    expect(scriptVerdict('在 GitHub Actions 里配置 pnpm install 和 vitest run', 'zh-CN')).toBe('unknown');
    expect(scriptVerdict('Использование TypeScript и React для разработки расширения Chrome', 'ru')).toBe('target');
    // A name or two in the target script does not make an English sentence a candidate.
    expect(scriptVerdict('The quick brown fox jumps over the lazy dog near the 长城 while tourists watch.', 'zh-CN')).toBe('foreign');
    expect(hasOwnScript('zh-CN')).toBe(true);
    expect(hasOwnScript('en')).toBe(false);
  });

  it('names the language of a page written in Chinese, Japanese or Korean by its script', () => {
    expect(scriptLanguage('首页 设置 关于 Dashboard 服务状态 全部正常运行')).toBe('zh');
    expect(scriptLanguage('これは日本語の文章です')).toBe('ja');
    expect(scriptLanguage('한국어로 쓴 문장입니다')).toBe('ko');
    expect(scriptLanguage('Home Settings About Dashboard')).toBe('');
    expect(scriptLanguage('12345 — 67%')).toBe('');
  });

  it('treats whitespace and case differences as the same text', () => {
    expect(sameText(' Hello\n World ', 'hello world')).toBe(true);
    expect(sameText('Hello', '你好')).toBe(false);
  });
});

describe('chunking', () => {
  it('respects both item and character limits', () => {
    expect(chunkTexts(['aaaa', 'bbbb', 'cc', 'd'], 8, 3)).toEqual([[0, 1], [2, 3]]);
    expect(chunkTexts(['a', 'b', 'c', 'd'], 100, 3)).toEqual([[0, 1, 2], [3]]);
    expect(chunkTexts(['x'.repeat(20)], 8, 3)).toEqual([[0]]);
  });
});

describe('settings comparison', () => {
  it('a pool read back with its keys in another order is the same pool', () => {
    const readBack = Object.fromEntries(Object.entries(FREE_POOL).sort(([a], [b]) => a.localeCompare(b)));
    expect(JSON.stringify([FREE_POOL])).not.toBe(JSON.stringify([readBack]));
    expect(canonicalJson([FREE_POOL])).toBe(canonicalJson([readBack]));
  });

  it('still tells a real change apart', () => {
    expect(canonicalJson({ members: ['a', 'b'] })).not.toBe(canonicalJson({ members: ['b', 'a'] }));
    expect(canonicalJson({ a: { x: 1 } })).not.toBe(canonicalJson({ a: { x: 2 } }));
  });
});
