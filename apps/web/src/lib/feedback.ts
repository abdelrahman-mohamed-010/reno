export type Toast = (text: string) => void;

export function errorData(error: unknown) {
  return error && typeof error === 'object' && 'data' in error ? error.data : undefined;
}

export function readableError(error: unknown, fallback = 'Reno couldn’t finish that request. Try again.') {
  const data = errorData(error);
  return typeof data === 'string' ? data : fallback;
}
