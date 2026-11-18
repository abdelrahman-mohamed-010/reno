import { useEffect, useState } from 'react';

export function useSearchTerm(value: string) {
  const [term, setTerm] = useState(value.trim());
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(value.trim()), 160);
    return () => window.clearTimeout(timer);
  }, [value]);
  return value.trim() ? term : '';
}
