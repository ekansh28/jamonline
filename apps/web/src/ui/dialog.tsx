import type { ComponentChildren } from 'preact';
import { useEffect, useId, useRef } from 'preact/hooks';
import { IconButton } from './button.tsx';

export interface DialogProps {
  open: boolean;
  /** Called on Esc, close button, backdrop click or form[method=dialog] submit. */
  onClose: () => void;
  title: ComponentChildren;
  /** Short supporting sentence under the title (aria-describedby). */
  description?: ComponentChildren;
  children?: ComponentChildren;
  /** Action row, right aligned. Put the primary action last. */
  footer?: ComponentChildren;
  size?: 'sm' | 'md' | 'lg';
  /** Prevent closing via backdrop click (e.g. while saving). Esc still works unless `dismissible` is false. */
  dismissible?: boolean;
  class?: string;
}

/**
 * Modal dialog on native <dialog> + showModal(): the browser provides the focus trap, inert background,
 * Esc handling and top-layer stacking. Focus returns to the opener on close.
 * Put `autofocus` on the field that should receive focus first; otherwise the first focusable element gets it.
 */
export function Dialog({ open, onClose, title, description, children, footer, size = 'md', dismissible = true, class: cls }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = 'd' + useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      class={'dialog dialog-' + size + (cls ? ' ' + cls : '')}
      aria-labelledby={id + '-t'}
      aria-describedby={description ? id + '-d' : undefined}
      onClose={() => { if (open) onCloseRef.current(); }}
      onCancel={(e) => { if (!dismissible) e.preventDefault(); }}
      onClick={(e) => { if (dismissible && e.target === ref.current) onCloseRef.current(); }}
    >
      {open && (
        <div class="dialog-inner">
          <header class="dialog-head">
            <div class="stack gap-1">
              <h2 id={id + '-t'} class="dialog-title">{title}</h2>
              {description && <p id={id + '-d'} class="dialog-desc">{description}</p>}
            </div>
            {dismissible && <IconButton icon="close" label="Close dialog" size="sm" onClick={() => onCloseRef.current()} />}
          </header>
          {children && <div class="dialog-body">{children}</div>}
          {footer && <footer class="dialog-foot">{footer}</footer>}
        </div>
      )}
    </dialog>
  );
}
