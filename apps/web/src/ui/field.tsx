import { cloneElement, isValidElement, type ComponentChildren, type InputHTMLAttributes, type SelectHTMLAttributes, type TextareaHTMLAttributes, type VNode } from 'preact';
import { useId } from 'preact/hooks';

export interface FieldProps {
  label: ComponentChildren;
  /** Helper text under the control (linked via aria-describedby). */
  hint?: ComponentChildren;
  /** Error message. Marks the control aria-invalid and is announced (role=alert). */
  error?: string | null | false;
  /** Visually mark optional fields instead of required ones. */
  optional?: boolean;
  /** Override the generated id (the control receives it). */
  id?: string;
  /** Right-aligned extra on the label row, e.g. a character counter. */
  aside?: ComponentChildren;
  class?: string;
  /** Exactly one control element (Input, Select, Textarea or a native control). */
  children: VNode<any>;
}

/** Label + control + hint + error. Wires id, aria-describedby and aria-invalid into the child. */
export function Field({ label, hint, error, optional, id, aside, class: cls, children }: FieldProps) {
  const auto = useId();
  const cid = id ?? 'f' + auto;
  const hintId = hint ? cid + '-hint' : undefined;
  const errId = error ? cid + '-err' : undefined;
  const describedBy = [errId, hintId].filter(Boolean).join(' ') || undefined;
  const control = isValidElement(children)
    ? cloneElement(children, { id: cid, 'aria-describedby': describedBy, 'aria-invalid': error ? true : undefined })
    : children;
  return (
    <div class={'field' + (error ? ' has-error' : '') + (cls ? ' ' + cls : '')}>
      <div class="field-label-row">
        <label class="field-label" for={cid}>
          {label}
          {optional && <span class="field-optional"> (optional)</span>}
        </label>
        {aside && <span class="field-aside">{aside}</span>}
      </div>
      {control}
      {error && <p class="field-error" id={errId} role="alert">{error}</p>}
      {hint && <p class="field-hint" id={hintId}>{hint}</p>}
    </div>
  );
}

type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> & { size?: 'sm' | 'md' | 'lg' };

export function Input({ class: cls, size = 'md', ...rest }: InputProps) {
  return <input class={'input input-' + size + (cls ? ' ' + cls : '')} {...(rest as any)} />;
}

export interface SelectOption { value: string; label: string; disabled?: boolean }

type SelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> & {
  options: SelectOption[];
  /** Adds a first empty option (value ""), e.g. "Any genre". */
  placeholder?: string;
  size?: 'sm' | 'md' | 'lg';
};

export function Select({ options, placeholder, class: cls, size = 'md', ...rest }: SelectProps) {
  return (
    <span class={'select-wrap select-' + size + (cls ? ' ' + cls : '')}>
      <select class="select" {...(rest as any)}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
      </select>
      <svg class="select-chevron" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5.5 8 4.5 4.5L14.5 8" /></svg>
    </span>
  );
}

export function Textarea({ class: cls, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea class={'input textarea' + (cls ? ' ' + cls : '')} rows={4} {...rest} />;
}

interface ToggleProps {
  label: ComponentChildren;
  hint?: ComponentChildren;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  name?: string;
  class?: string;
}

/** Native checkbox with custom box; whole row is the click target. */
export function Checkbox({ label, hint, checked, onChange, disabled, name, class: cls }: ToggleProps) {
  const id = 'c' + useId();
  return (
    <div class={'toggle-row' + (cls ? ' ' + cls : '')}>
      <input
        type="checkbox" class="checkbox" id={id} name={name} checked={checked} disabled={disabled}
        aria-describedby={hint ? id + '-h' : undefined}
        onChange={(e) => onChange(e.currentTarget.checked)}
      />
      <span class="toggle-text">
        <label for={id}>{label}</label>
        {hint && <span class="field-hint" id={id + '-h'}>{hint}</span>}
      </span>
    </div>
  );
}

/** On/off setting that applies immediately. Rendered as checkbox with role="switch". */
export function Switch({ label, hint, checked, onChange, disabled, name, class: cls }: ToggleProps) {
  const id = 's' + useId();
  return (
    <div class={'toggle-row switch-row' + (cls ? ' ' + cls : '')}>
      <span class="toggle-text">
        <label for={id}>{label}</label>
        {hint && <span class="field-hint" id={id + '-h'}>{hint}</span>}
      </span>
      <input
        type="checkbox" role="switch" class="switch" id={id} name={name} checked={checked} disabled={disabled}
        aria-checked={checked}
        aria-describedby={hint ? id + '-h' : undefined}
        onChange={(e) => onChange(e.currentTarget.checked)}
      />
    </div>
  );
}
