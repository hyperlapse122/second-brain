export interface ShareConfig {
  origin: string;
  accessToken: string;
  /** Milliseconds since the epoch. */
  expiresAt: number;
  workspace: string | null;
}

// iOS shares the native session directly. Metro uses the Android writer on Android.
export async function writeShareConfig(_config: ShareConfig | null): Promise<void> {}
