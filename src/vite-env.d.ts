/// <reference types="vite/client" />

declare const __APP_VERSION__: string;

// the bundled Aldermere demo seed (scripts/seed-aldermere.mjs regenerates it)
declare module '*/seed-vault.json' {
  const seed: {
    name: string;
    synthetic: boolean;
    license: string;
    note: string;
    version: number;
    files: Record<string, string>;
  };
  export default seed;
}

declare module 'virtual:morrow-emoji' {
  // file names of the bundled emoji images, lower case code points joined by dashes
  export const EMOJI_FILES: Set<string>;
}
