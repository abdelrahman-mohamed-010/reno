/** A button in the toast, such as Undo. */
export type ToastAction = { label: string; run: () => void };
export type Toast = (text: string, action?: ToastAction) => void;

export function errorData(error: unknown) {
  return error && typeof error === 'object' && 'data' in error ? error.data : undefined;
}

export function readableError(error: unknown, fallback = 'Reno couldn’t finish that request. Try again.') {
  const data = errorData(error);
  return typeof data === 'string' ? data : fallback;
}
