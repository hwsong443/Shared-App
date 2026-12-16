type Doc = { path: string; data: Record<string, unknown>; serverTime?: string[] };
export const DAYS: number;
export const END: string;
export function dateKeys(end?: string, n?: number): string[];
export function generate(uid: string): { recipes: Doc[]; versions: Doc[]; meals: Doc[]; items: Doc[] };
export function projectStorage(docs: Doc[]): { docBytes: number; indexBytes: number };
