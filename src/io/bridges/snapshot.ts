import { first, type Observable } from "rxjs";

export function snapshot<T>(source: Observable<T>): T {
  let result: { value: T } | { error: unknown } | undefined;
  const subscription = source.pipe(first()).subscribe({
    next: (value) => { result = { value }; },
    error: (error: unknown) => { result = { error }; },
  });
  subscription.unsubscribe();
  if (result === undefined) throw new Error("Expected the source to emit synchronously");
  if ("error" in result) throw result.error;
  return result.value;
}
