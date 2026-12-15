"use client";

import { useCallback, useEffect, useRef, type FormEvent } from "react";

type ActionFormState = {
  status: string;
  conflict?: boolean;
};

function restoreFormDraft(form: HTMLFormElement, entries: Array<[string, string]>) {
  const valuesByName = new Map<string, string[]>();
  for (const [name, value] of entries) {
    valuesByName.set(name, [...(valuesByName.get(name) ?? []), value]);
  }

  const occurrenceByName = new Map<string, number>();
  for (const control of Array.from(form.elements)) {
    if (!(control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement)) continue;
    if (!control.name || control instanceof HTMLInputElement && ["button", "submit", "reset", "image", "file"].includes(control.type)) continue;

    const values = valuesByName.get(control.name);
    if (!values) continue;

    if (control instanceof HTMLInputElement && (control.type === "checkbox" || control.type === "radio")) {
      control.checked = values.includes(control.value);
      continue;
    }

    if (control instanceof HTMLSelectElement) {
      if (control.multiple) {
        for (const option of Array.from(control.options)) option.selected = values.includes(option.value);
      } else {
        control.value = values[0] ?? "";
      }
      continue;
    }

    const occurrence = occurrenceByName.get(control.name) ?? 0;
    control.value = values[Math.min(occurrence, values.length - 1)] ?? "";
    occurrenceByName.set(control.name, occurrence + 1);
  }
}

export function usePreservedFormDraft<T extends ActionFormState>(
  formRef: { current: HTMLFormElement | null },
  state: T,
) {
  const submittedEntriesRef = useRef<Array<[string, string]> | null>(null);

  const preserveSubmittedDraft = useCallback((event: FormEvent<HTMLFormElement>) => {
    submittedEntriesRef.current = Array.from(new FormData(event.currentTarget).entries())
      .filter((entry): entry is [string, string] => typeof entry[1] === "string");
  }, []);

  useEffect(() => {
    if (state.status !== "error" || !state.conflict || !submittedEntriesRef.current || !formRef.current) return;
    const timer = window.setTimeout(() => {
      if (formRef.current && submittedEntriesRef.current) {
        restoreFormDraft(formRef.current, submittedEntriesRef.current);
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [formRef, state]);

  return preserveSubmittedDraft;
}
