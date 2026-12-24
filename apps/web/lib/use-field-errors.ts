import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';

/**
 * Alan hataları; `values` içinde değeri değişen alanın hatası hemen kalkar, öbürleri durur. Otomatik doldurma da değişiklik
 * sayılır. Alt yollar (`neighborhoods.0`) üst alanla birlikte kalkar.
 */
export function useFieldErrors(values: Record<string, string>): [Record<string, string>, Dispatch<SetStateAction<Record<string, string>>>] {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const snapshot = JSON.stringify(values);
  const previous = useRef(snapshot);
  useEffect(() => {
    if (previous.current === snapshot) return;
    const before = JSON.parse(previous.current) as Record<string, string>;
    const now = JSON.parse(snapshot) as Record<string, string>;
    previous.current = snapshot;
    const changed = Object.keys(now).filter((k) => before[k] !== now[k]);
    setErrors((e) => {
      const left = Object.entries(e).filter(([k]) => !changed.some((c) => k === c || k.startsWith(`${c}.`)));
      return left.length === Object.keys(e).length ? e : Object.fromEntries(left);
    });
  }, [snapshot]);
  return [errors, setErrors];
}
