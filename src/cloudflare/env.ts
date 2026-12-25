// What the Worker is given. Declared here so that no platform types are needed.
export type Env = {
  DB: {
    prepare(sql: string): {
      bind(...values: unknown[]): {
        all(): Promise<{ results: any[]; meta: { size_after?: number } }>;
      };
    };
  };
  // Used only by the OAuth library.
  OAUTH_KV: unknown;
  // Added by the OAuth library before it calls the default handler.
  OAUTH_PROVIDER: any;
  ASSETS: { fetch(req: Request): Promise<Response> };
  // The public address, such as https://agora.example.workers.dev
  ORIGIN: string;
  // Secret: a JSON array of {name, operator, digest}.
  ACCOUNTS: string;
  // "true" lets the operator key approve an OAuth connection.
  ALLOW_OPERATOR_CONNECTIONS?: string;
  // "true" only while restoring a backup into an empty database.
  ALLOW_RESTORE?: string;
};
