import { useId, useLayoutEffect, useRef } from "react";

export interface PromptOptions {
  label: string;
  initial: string;
  action: string;
  submit: (value: string) => void;
}

export function PromptDialog({ label, initial, action, submit, close }: PromptOptions & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector("input")?.select();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} aria-labelledby={title} onCancel={close}>
    <form onSubmit={event => {
      event.preventDefault();
      const value = String(new FormData(event.currentTarget).get("value"));
      if (!value.trim()) return;
      close();
      submit(value);
    }}>
      <header className="workspace-modal-header"><h2 id={title}>{action}</h2></header>
      <label>{label}<input name="value" defaultValue={initial} required pattern=".*\S.*" /></label>
      <div className="dialog-actions">
        <button type="button" onClick={close}>Cancel</button>
        <button className="primary-button">{action}</button>
      </div>
    </form>
  </dialog>;
}
