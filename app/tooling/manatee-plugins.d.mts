import type { Plugin } from 'vite';

export function manateePlugins(choice: { wallet: string | undefined; localNetwork: boolean }): Plugin[];
