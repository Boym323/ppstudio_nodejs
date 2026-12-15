"use client";

import { useCallback, useEffect, useRef, type FormEvent } from "react";

type ActionFormState = {
  status: string;
  conflict?: boolean;
};

type PreservedDraft = {
  entries: Array<[string, string]>;
  uncheckedCheckboxNames: string[];
};

export function getUncheckedCheckboxNames(controls: ReadonlyArray<{ name: string; type: string; checked: boolean }>) {
  return controls.filter((control) => control.type === "checkbox" && control.name && !control.checked).map((control) => control.name);
}

function restoreFormDraft(form: HTMLFormElement, draft: PreservedDraft) {
  const valuesByName = new Map<string, string[]>();
  for (const [name, value] of draft.entries) {
    valuesByName.set(name, [...(valuesByName.get(name) ?? []), value]);
  }

  const occurrenceByName = new Map<string, number>();
  for (const control of Array.from(form.elements)) {
    if (!(control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement)) continue;
    if (!control.name || control instanceof HTMLInputElement && ["button", "submit", "reset", "image", "file"].includes(control.type)) continue;

    if (control instanceof HTMLInputElement && (control.type === "checkbox" || control.type === "radio")) {
      const values = valuesByName.get(control.name);
      if (values || draft.uncheckedCheckboxNames.includes(control.name)) {
        control.checked = values?.includes(control.value) ?? false;
      }
      continue;
    }

    const values = valuesByName.get(control.name);
    if (!values) continue;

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
  const submittedEntriesRef = useRef<PreservedDraft | null>(null);

  const preserveSubmittedDraft = useCallback((event: FormEvent<HTMLFormElement>) => {
    const form = event.currentTarget;
    submittedEntriesRef.current = {
      entries: Array.from(new FormData(form).entries())
        .filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      uncheckedCheckboxNames: getUncheckedCheckboxNames(Array.from(form.elements)
        .filter((control): control is HTMLInputElement => control instanceof HTMLInputElement)
        .map(({ name, type, checked }) => ({ name, type, checked }))),
    };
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
