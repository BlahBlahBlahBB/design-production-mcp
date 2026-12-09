import { z } from 'zod';
import { currentDocumentBinding, documentTokenSchema } from './document-identity.js';

export type BoundObjectReferences = { sourceToken: string; handles: string[] };

export const objectReferencesSchema = z.array(z.string().min(1).max(100)).min(1).optional().describe(
  'Required for document-bound explicit UUID writes. Pass one object_reference from get_document_structure for each UUID in request order. References must come from the same open document.',
);

export function requireBoundObjectReferences(ids: string[], references: string[] | undefined): void {
  const binding = currentDocumentBinding();
  if (!binding) return;
  if (!references) throw new Error('DPM_OBJECT_REFERENCE_REQUIRED: Read object_reference from get_document_structure for each UUID.');
  if (references.length !== ids.length) throw new Error('DPM_OBJECT_REFERENCE_COUNT_MISMATCH: Supply one reference per UUID.');
  const tokens = references.map(value => {
    const parts = value.split('~');
    if (parts.length !== 2 || !documentTokenSchema.safeParse(parts[0]).success ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(parts[1])) {
      throw new Error('DPM_OBJECT_REFERENCE_INVALID: Use a reference issued by this Runtime.');
    }
    return parts[0];
  });
  const sourceToken = tokens[0];
  if (tokens.some(token => token !== sourceToken)
      || (binding.target.document_token && binding.target.document_token !== sourceToken)) {
    throw new Error('DPM_OBJECT_REFERENCE_SOURCE_MISMATCH: Reference and target must come from the same open document.');
  }
  binding.objectReferences = { sourceToken, handles: references };
}
