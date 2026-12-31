/// <reference types="vite/client" />

declare const __APP_API_BASE_URL__: string;

interface ImportMetaEnv {
  readonly APP_API_BASE_URL?: string;
  readonly VITE_API_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
