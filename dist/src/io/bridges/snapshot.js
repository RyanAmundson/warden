import { first } from "rxjs";
export function snapshot(source) {
    let result;
    const subscription = source.pipe(first()).subscribe({
        next: (value) => { result = { value }; },
        error: (error) => { result = { error }; },
    });
    subscription.unsubscribe();
    if (result === undefined)
        throw new Error("Expected the source to emit synchronously");
    if ("error" in result)
        throw result.error;
    return result.value;
}
