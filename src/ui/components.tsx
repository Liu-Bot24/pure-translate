import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import { LANGUAGES } from '@/lib/languages';
import { engineChoices, engineLabel, imageEngineChoices, promptEngineChoices } from '@/lib/router';
import type { Settings } from '@/lib/settings';
import { t } from '@/lib/i18n';

export const ICON_PATHS = {
  close: 'M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6z',
  settings: 'M19.4 13a7.5 7.5 0 0 0 0-2l2.1-1.6-2-3.4-2.5 1a7.3 7.3 0 0 0-1.7-1L15 3.3h-4l-.4 2.7a7.3 7.3 0 0 0-1.7 1l-2.5-1-2 3.4L6.6 11a7.5 7.5 0 0 0 0 2l-2.1 1.6 2 3.4 2.5-1c.5.4 1.1.7 1.7 1l.4 2.7h4l.4-2.7c.6-.3 1.2-.6 1.7-1l2.5 1 2-3.4-2.1-1.6zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z',
  keyboard: 'M20 5H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 12H4V7h16v10zM6 9h2v2H6zm4 0h2v2h-2zm4 0h2v2h-2zm-8 4h2v2H6zm4 0h8v2h-8z',
  trash: 'M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z',
  up: 'M7.4 15.4 12 10.8l4.6 4.6L18 14l-6-6-6 6z',
  down: 'M7.4 8.6 12 13.2l4.6-4.6L18 10l-6 6-6-6z',
  plus: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6z',
  eye: 'M12 5C7 5 2.7 8.1 1 12c1.7 3.9 6 7 11 7s9.3-3.1 11-7c-1.7-3.9-6-7-11-7zm0 11.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9zm0-7a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
};

export function Icon({ name }: { name: keyof typeof ICON_PATHS }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}

export function Card(props: { title?: ComponentChildren; desc?: ComponentChildren; actions?: ComponentChildren; flush?: boolean; children?: ComponentChildren }) {
  return (
    <section class="card">
      {props.title !== undefined && (
        <div class="card-head">
          <div class="grow">
            <h2>{props.title}</h2>
            {props.desc !== undefined && <p class="desc">{props.desc}</p>}
          </div>
          {props.actions}
        </div>
      )}
      <div class={`card-body${props.flush ? ' flush' : ''}`}>{props.children}</div>
    </section>
  );
}

export function PageHead({ title, desc }: { title: string; desc?: string }) {
  return (
    <header class="page-head">
      <h1>{title}</h1>
      {desc && <p>{desc}</p>}
    </header>
  );
}

export function Field(props: { label: ComponentChildren; hint?: ComponentChildren; block?: boolean; top?: boolean; wide?: boolean; children: ComponentChildren }) {
  const classes = ['field', props.block ? 'block' : '', props.top ? 'top' : ''].filter(Boolean).join(' ');
  return (
    <div class={classes}>
      <div class="field-text">
        <div class="field-label">{props.label}</div>
        {props.hint !== undefined && <div class="field-hint">{props.hint}</div>}
      </div>
      <div class={`field-control${props.wide ? ' wide' : ''}`}>{props.children}</div>
    </div>
  );
}

export function Switch(props: { checked: boolean; disabled?: boolean; label?: string; onChange: (checked: boolean) => void }) {
  return (
    <label class="switch">
      <input
        type="checkbox"
        aria-label={props.label}
        checked={props.checked}
        disabled={props.disabled}
        onChange={(event) => props.onChange(event.currentTarget.checked)}
      />
      <span />
    </label>
  );
}

export const AUTHOR_LINK = 'https://blog.liu-qi.cn/tools/';

export function AuthorLink() {
  return (
    <a class="author-link" href={AUTHOR_LINK} target="_blank" rel="noopener noreferrer">
      Created by @liuqi
    </a>
  );
}

export function Segmented<T extends string>(props: { value: T; options: readonly (readonly [T, string])[]; fill?: boolean; onChange: (value: T) => void }) {
  return (
    <div class={`seg${props.fill ? ' fill' : ''}`} role="group">
      {props.options.map(([value, label]) => (
        <button type="button" key={value} class={value === props.value ? 'on' : ''} aria-pressed={value === props.value} onClick={() => props.onChange(value)}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function Select<T extends string>(props: { value: T; options: readonly (readonly [T, string])[]; label?: string; id?: string; onChange: (value: T) => void }) {
  return (
    <select id={props.id} aria-label={props.label} class="input" value={props.value} onChange={(event) => props.onChange(event.currentTarget.value as T)}>
      {props.options.map(([value, label]) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </select>
  );
}

/** Commits when the field loses focus or Enter is pressed, not on every keystroke. */
export function TextInput(props: { value: string; id?: string; secret?: boolean; placeholder?: string; label?: string; invalid?: boolean; onCommit: (value: string) => void }) {
  return (
    <input
      id={props.id}
      class={`input${props.invalid ? ' invalid' : ''}`}
      type={(props.secret ? 'password' : 'text') as 'text'}
      autocomplete="off"
      aria-label={props.label}
      spellcheck={false}
      placeholder={props.placeholder}
      value={props.value}
      onChange={(event) => props.onCommit(event.currentTarget.value)}
    />
  );
}

/** An empty field means "not set", which is null unless a fallback is given. */
export function NumberInput(props: { value: number | null; min?: number; max?: number; step?: number; placeholder?: string; label?: string; onCommit: (value: number | null) => void }) {
  return (
    <input
      class="input"
      type="number"
      aria-label={props.label}
      min={props.min}
      max={props.max}
      step={props.step}
      placeholder={props.placeholder}
      value={props.value ?? ''}
      onChange={(event) => {
        const raw = event.currentTarget.value.trim();
        if (raw === '') {
          props.onCommit(null);
          return;
        }
        let next = Number(raw);
        if (!Number.isFinite(next)) return;
        if (props.min !== undefined) next = Math.max(props.min, next);
        if (props.max !== undefined) next = Math.min(props.max, next);
        event.currentTarget.value = String(next);
        props.onCommit(next);
      }}
    />
  );
}

export function TextArea(props: { value: string; id?: string; rows?: number; placeholder?: string; invalid?: boolean; mono?: boolean; label?: string; onCommit: (value: string) => void }) {
  return (
    <textarea
      id={props.id}
      class={`input${props.invalid ? ' invalid' : ''}${props.mono ? ' mono' : ''}`}
      aria-label={props.label}
      rows={props.rows ?? 3}
      spellcheck={false}
      placeholder={props.placeholder}
      value={props.value}
      onChange={(event) => props.onCommit(event.currentTarget.value)}
    />
  );
}

export function LanguageSelect(props: { value: string; id?: string; label?: string; emptyLabel?: string; onChange: (value: string) => void }) {
  const options: [string, string][] = LANGUAGES.map((lang) => [lang.code, lang.label]);
  if (props.emptyLabel) options.unshift(['', props.emptyLabel]);
  return <Select id={props.id} label={props.label} value={props.value} options={options} onChange={props.onChange} />;
}

export function LanguageChips({ value, onChange }: { value: string[]; onChange: (value: string[]) => void }) {
  return (
    <div class="chips">
      {LANGUAGES.map((lang) => {
        const on = value.includes(lang.code);
        return (
          <button
            type="button"
            key={lang.code}
            class={`chip${on ? ' on' : ''}`}
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((code) => code !== lang.code) : [...value, lang.code])}
          >
            {lang.label}
          </button>
        );
      })}
    </div>
  );
}

/** Picks a model or pool. An empty value means "same as the given fallback". */
export function EngineSelect(props: { settings: Settings; value: string; id?: string; label?: string; emptyLabel?: string; promptOnly?: boolean; imageOnly?: boolean; onChange: (value: string) => void }) {
  const { settings, value, emptyLabel, promptOnly, imageOnly } = props;
  const choices = imageOnly ? imageEngineChoices(settings) : promptOnly ? promptEngineChoices(settings) : engineChoices(settings);
  const options: [string, string][] = choices.map(({ ref, label }) => [ref, label]);
  if (emptyLabel) options.unshift(['', emptyLabel]);
  // The default model of a provider, or something since switched off, is still the current choice.
  if (value && !options.some(([ref]) => ref === value)) options.unshift([value, engineLabel(settings, value)]);
  return <Select id={props.id} label={props.label} value={value} options={options} onChange={props.onChange} />;
}

export function Modal(props: { title: string; onClose: () => void; footer?: ComponentChildren; children: ComponentChildren }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props.onClose]);
  return (
    <div class="overlay" onMouseDown={(event) => event.target === event.currentTarget && props.onClose()}>
      <div class="modal" role="dialog" aria-label={props.title}>
        <div class="modal-head">
          <h2 class="grow">{props.title}</h2>
          <button type="button" class="btn ghost icon sm" aria-label={t('关闭^close')} onClick={props.onClose}>
            <Icon name="close" />
          </button>
        </div>
        <div class="modal-body">{props.children}</div>
        {props.footer && <div class="modal-foot">{props.footer}</div>}
      </div>
    </div>
  );
}
