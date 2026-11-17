import type { Plugin } from 'vite';

export function frontendApiFromKey(key: string): string;
export function buildPreconnectTags(host: string): string;
export default function clerkPreconnect(): Plugin;
