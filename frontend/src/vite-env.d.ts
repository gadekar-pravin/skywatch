/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** '1' builds the read-only replay site: data comes from static JSON, not /api */
  readonly VITE_STATIC_REPLAY?: string;
}
