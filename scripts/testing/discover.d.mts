export function reachableCode(file: string, read?: (file: string) => string, seen?: Set<string>): string;
export function canCost(text: string): boolean;
export function scriptsThatCanCost(dir?: string): string[];
