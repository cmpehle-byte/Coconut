/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * Origin of the game server when the client is hosted separately from the
   * backend (hybrid deploy), e.g. "https://coconuts.onrender.com".
   * Leave unset for single-service deploys — the client then uses its own
   * origin for both REST and WebSocket traffic.
   */
  readonly VITE_SERVER_ORIGIN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
