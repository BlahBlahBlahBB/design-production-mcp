export interface IdentityFile {
  path: string;
  origin?: 'tracked' | 'untracked';
  type: 'file' | 'directory' | 'symlink' | 'missing' | 'unsupported';
  mode?: number;
  size?: number;
  sha256?: string;
  target?: string;
}

export interface SourceIdentityManifest {
  schemaVersion: number;
  buildId: string;
  buildConfiguration: string;
  runtimeDomain: string;
  buildStartedAt: string;
  buildFinishedAt: string | null;
  sourceRevision: string;
  sourceBranch: string;
  sourceDirty: boolean;
  sourceFingerprint: string;
  sourceFiles: IdentityFile[];
  dependencies: Array<{ path: string; sha256?: string; status?: string }>;
  toolchain: { node: string; nodeExecutable: string; swift: string };
  buildProducts: Record<string, unknown> | null;
  signature: Record<string, unknown> | null;
}

export function snapshotTree(root: string): Promise<{ files: IdentityFile[]; sha256: string }>;
export function captureSourceIdentity(sourceRoot: string, options?: {
  buildId?: string; buildConfiguration?: string; buildStartedAt?: string; runtimeDomain?: string;
}): Promise<SourceIdentityManifest>;
