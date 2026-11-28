import { z } from 'zod';
import semver from 'semver';

export const contributionIdSchema = z.string().regex(/^[a-z][a-z0-9.-]*$/);

export const extensionManifestSchema = z.strictObject({
  id: contributionIdSchema,
  name: z.string().trim().min(1),
  version: z.string()
    .refine((version) => semver.valid(version) !== null)
    .catch('0.0.0')
    .optional(),
  main: z.string().min(1),
});
export type ExtensionManifest = z.infer<typeof extensionManifestSchema>;

export interface ManifestContext {
  readonly glinkVersion: string;
}

export type ManifestFunction = (context: ManifestContext) => ExtensionManifest;
