// An Arabic keyboard types ١٢ (or the Persian ۱۲), and every number field's parser, its `pattern` and the server's
// expect 12. Not a client module: the root layout inlines DIGITS_SCRIPT, so every field typed in, on every page, before
// or after hydration, gets ASCII digits as it is typed, wherever its value is parsed afterwards.

/** Arabic-Indic and Persian digits to ASCII (U+0660–9 and U+06F0–9: the low 4 bits are the digit); ٫ to the decimal comma. */
export const toAscii = (s: string) => s.replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 15)).replace(/٫/g, ",");

// Capture, before React's listener: the native setter skips React's value tracker, so a controlled field's onChange
// still sees the change, with ASCII digits. Same length, so the caret stays put.
export const DIGITS_SCRIPT =
  'addEventListener("input",function(e){var t=e.target;' +
  'if(!(t instanceof HTMLInputElement)||e.isComposing||!/^(numeric|decimal|tel)$/.test(t.inputMode||t.type))return;' +
  `var v=t.value,a=(${toAscii})(v);if(a===v)return;var s=t.selectionStart;` +
  'Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(t,a);t.setSelectionRange(s,s)},true)';
