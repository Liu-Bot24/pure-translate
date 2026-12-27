import { t } from '@/lib/i18n';
import { stripMarkup } from '@/lib/markup';
import type { Passage } from './model';

/** Local words are already visibility-filtered by the segmenter. Never
 * read textContent here or send code and hidden formula layers to a model. */
export function readingText(passage: Passage, value: string): string {
  if (!passage.parts.size) return value;
  return stripMarkup(value, id => {
    const part = passage.parts.get(id);
    return part?.formula ? '[' + t('公式') + ']' : part?.words ?? '';
  });
}
