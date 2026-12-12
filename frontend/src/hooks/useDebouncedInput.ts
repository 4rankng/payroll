import { useState, useEffect, useRef, useCallback } from 'react';

/**
 * Manages a debounced search input.
 * - `localValue` drives the <input> directly (no jerk on every keystroke)
 * - `onCommit` fires after `debounceMs` of inactivity
 * - Syncs inward only when `externalValue` is cleared to '' (e.g. "clear filters")
 *
 * Uses a ref for `onCommit` so the debounce timer is never reset by parent re-renders
 * that pass a new function reference.
 */
export function useDebouncedInput(
  externalValue: string,
  onCommit: (value: string) => void,
  debounceMs = 300,
  onChange?: (value: string) => void,
) {
  const [localValue, setLocalValue] = useState(externalValue);
  const timerRef = useRef<number | undefined>(undefined);
  // Stable refs — never cause the callbacks below to re-create
  const onCommitRef = useRef(onCommit);
  useEffect(() => { onCommitRef.current = onCommit; }, [onCommit]);
  const onChangeRef = useRef(onChange);
  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);
  // Sync inward only on external clear
  useEffect(() => {
    if (externalValue === '') setLocalValue('');
  }, [externalValue]);

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const value = e.target.value;
      setLocalValue(value);
      onChangeRef.current?.(value);
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => onCommitRef.current(value), debounceMs);
    },
    [debounceMs],
  );

  const handleClear = useCallback(() => {
    window.clearTimeout(timerRef.current);
    setLocalValue('');
    onChangeRef.current?.('');
    onCommitRef.current('');
  }, []);

  useEffect(() => {
    return () => {
      window.clearTimeout(timerRef.current);
    };
  }, []);

  return { localValue, handleChange, handleClear };
}
