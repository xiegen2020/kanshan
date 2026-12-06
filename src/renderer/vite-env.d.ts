/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_OFFLINE_DEMO?: string;
  readonly VITE_CLOUD_WEB?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
