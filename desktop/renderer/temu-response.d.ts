declare module './temu-response.js' {
  export function readCollectionList(value: unknown): Record<string, unknown>[];
  export function collectTemuImageUrls(value: unknown, output?: string[], key?: string): string[];
  export function normalizeTemuItem(value: unknown): Record<string, unknown> & {image_urls: string[]};
}
export {};
