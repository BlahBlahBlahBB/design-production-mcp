import { createHash } from 'node:crypto';
import type { CoreWriteState } from './journal.js';

export type TrustedTerminalState = Extract<CoreWriteState, 'confirmed_success' | 'confirmed_not_written' | 'known_partial_write' | 'unknown_execution_result'>;

const DPM_PREWRITE_STAGES = new Set(['identity', 'preflight', 'resolution', 'expected-state', 'editability']);

export interface TrustedTemplateVariantSnapshot {
  sourceArtboardIndex: number | null;
  bindings: Array<{
    source: 'inline' | 'json_file';
    sourceUuid?: string;
    values: string[];
  }>;
}

// The Guard wraps an MCP handler, so it receives the caller's original input
// rather than the handler's internal values_json_path hydration.  Keep that
// hydration only in process memory, keyed by the exact validated input object:
// it never crosses an MCP response, diagnostic, or journal boundary.
const trustedTemplateVariantSnapshots = new WeakMap<object, TrustedTemplateVariantSnapshot>();

export function bindTrustedTemplateVariantSnapshot(request: object, snapshot: TrustedTemplateVariantSnapshot): void {
  trustedTemplateVariantSnapshots.set(request, {
    sourceArtboardIndex: snapshot.sourceArtboardIndex,
    bindings: snapshot.bindings.map((binding) => ({
      source: binding.source,
      sourceUuid: binding.sourceUuid,
      values: [...binding.values],
    })),
  });
}

function trustedTemplateVariantSnapshot(request: unknown): TrustedTemplateVariantSnapshot | null {
  return typeof request === 'object' && request !== null
    ? trustedTemplateVariantSnapshots.get(request) ?? null
    : null;
}

/**
 * Classifies only existing, structured postconditions. It never reads exception
 * text, and a resolved MCP handler is not evidence of a completed Illustrator
 * mutation. Unrecognised shapes intentionally remain unknown.
 */
export function classifyTrustedWriteResult(toolName: string, _input: unknown, result: unknown): TrustedTerminalState {
  if (isDpmOperation(toolName)) return classifyDpm(result);
  const payload = structuredCorePayload(result);
  if (!payload) return 'unknown_execution_result';
  if (toolName === 'generate_template_variants') return classifyTemplateVariants(_input, payload);
  if (toolName === 'set_typography') return classifyTypography(_input, payload);
  if (toolName === 'modify_object' || toolName === 'modify_objects') return classifyModifyObjects(toolName, _input, payload);
  return 'unknown_execution_result';
}

function structuredCorePayload(result: unknown): Record<string, unknown> | null {
  if (!isRecord(result)) return null;
  // MCP failures are transport/dispatcher-visible but cannot prove whether a
  // dispatched Illustrator write stopped. Never reinterpret their text.
  if (result.isError === true) return null;
  const content = result.content;
  // The audited Core tools all return exactly one JSON text content item via
  // formatToolResult. Do not treat arbitrary top-level fields, other content
  // types, or a textual fragment as runner evidence.
  if (!Array.isArray(content) || content.length !== 1 || !isRecord(content[0])
    || content[0].type !== 'text' || typeof content[0].text !== 'string') return null;
  try {
    const parsed = JSON.parse(content[0].text);
    return isRecord(parsed) ? parsed : null;
  } catch { return null; }
}

function classifyTemplateVariants(input: unknown, payload: Record<string, unknown>): TrustedTerminalState {
  if (payload.success === false && payload.preflight === 'FAILED_NO_MUTATION') return 'confirmed_not_written';
  // A result emitted after the generator caught an error has attempted rollback,
  // but its helpers do not provide a final DOM readback.  Even a shape that
  // resembles post-write verification therefore cannot prove the final state.
  // Only the normal, completed verification path is allowed to classify either
  // a full success or a known partial write.
  if (payload.execution_outcome !== 'completed_postwrite_verification' || payload.preflight !== undefined) {
    return 'unknown_execution_result';
  }
  const request = templateVariantRequest(input);
  if (!request) return 'unknown_execution_result';
  const requested = positiveInteger(payload.requested_count);
  const generated = positiveInteger(payload.generated_variant_count);
  const success = integer(payload.success_count);
  const failed = integer(payload.failed_variant_count);
  const verification = isRecord(payload.verification) ? payload.verification : null;
  const valueSourceHashes = templateValueSourceHashes(payload.value_sources, request.bindings, requested ?? 0);
  const failedBindingVariants = verification && valueSourceHashes && requested
    ? templateBindingEvidenceMatches(verification, request.bindings, valueSourceHashes, request.sourceArtboardIndex, requested, payload.variant_artboard_indices, payload.source_artboard_index)
    : null;
  if (!verification || !requested || generated !== requested || success === null || failed === null || success + failed !== requested
    || integer(payload.text_binding_count) !== request.bindings.length
    || (request.inlineVariantCount !== null && request.inlineVariantCount !== requested)
    || !valueSourceHashes
    || !failedBindingVariants) {
    return 'unknown_execution_result';
  }
  const mismatchCount = integer(verification.mismatch_count);
  const mismatches = verification.mismatches;
  if (mismatchCount === null || !Array.isArray(mismatches) || mismatchCount !== mismatches.length) return 'unknown_execution_result';
  const failedVariants = templateMismatchVariants(mismatches, requested, request.bindings.length);
  if (!failedVariants) return 'unknown_execution_result';
  if (payload.success === true && success === requested && failed === 0
    && integer(verification.verified_variants) === requested && integer(verification.failed_variants) === 0
    && mismatchCount === 0 && failedVariants.size === 0 && failedBindingVariants.size === 0) return 'confirmed_success';
  if (payload.success === false && success > 0 && failed > 0
    && integer(verification.verified_variants) === success && integer(verification.failed_variants) === failed
    && sameNumberSet(failedVariants, failedBindingVariants) && failedVariants.size === failed && mismatchCount > 0) return 'known_partial_write';
  return 'unknown_execution_result';
}

interface TemplateBindingRequest {
  source: 'inline' | 'json_file';
  sourceUuid?: string;
  values?: string[];
}

interface TemplateVariantRequest {
  bindings: TemplateBindingRequest[];
  inlineVariantCount: number | null;
  sourceArtboardIndex: number | null;
}

function templateVariantRequest(input: unknown): TemplateVariantRequest | null {
  if (!isRecord(input) || !Array.isArray(input.text_bindings) || input.text_bindings.length === 0) return null;
  const bindings: TemplateBindingRequest[] = [];
  const externalBindingIndexes: number[] = [];
  let inlineVariantCount: number | null = null;
  for (const rawBinding of input.text_bindings) {
    if (!isRecord(rawBinding)) return null;
    const sourceUuid = typeof rawBinding.source_uuid === 'string' ? rawBinding.source_uuid : undefined;
    const inline = rawBinding.values;
    const path = rawBinding.values_json_path;
    if (Array.isArray(inline) && inline.length > 0 && inline.every((value) => typeof value === 'string') && path === undefined) {
      if (inlineVariantCount !== null && inlineVariantCount !== inline.length) return null;
      inlineVariantCount = inline.length;
      bindings.push({ source: 'inline', sourceUuid, values: inline });
    } else if (typeof path === 'string' && path.length > 0 && inline === undefined) {
      bindings.push({ source: 'json_file', sourceUuid });
      externalBindingIndexes.push(bindings.length - 1);
    } else return null;
  }
  const sourceArtboardIndex = input.source_artboard_index === undefined ? null : integer(input.source_artboard_index);
  if (input.source_artboard_index !== undefined && sourceArtboardIndex === null) return null;
  if (externalBindingIndexes.length > 0) {
    const snapshot = trustedTemplateVariantSnapshot(input);
    if (!snapshot || snapshot.sourceArtboardIndex !== sourceArtboardIndex || snapshot.bindings.length !== bindings.length) return null;
    for (const index of externalBindingIndexes) {
      const trusted = snapshot.bindings[index];
      if (!trusted || trusted.source !== 'json_file' || trusted.sourceUuid !== bindings[index].sourceUuid
        || trusted.values.length === 0 || !trusted.values.every((value) => typeof value === 'string')) return null;
      bindings[index].values = trusted.values;
    }
  }
  return { bindings, inlineVariantCount, sourceArtboardIndex };
}

function templateValueSourceHashes(value: unknown, bindings: TemplateBindingRequest[], variantCount: number): string[] | null {
  if (!Array.isArray(value) || value.length !== bindings.length) return null;
  const seen = new Set<number>();
  const hashes: string[] = [];
  for (let index = 0; index < value.length; index++) {
    const source = value[index];
    if (!isRecord(source) || source.binding_index !== index || seen.has(index)
      || (source.source !== 'inline' && source.source !== 'json_file')
      || source.source !== bindings[index].source
      || integer(source.value_count) !== variantCount
      || typeof source.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(source.sha256)
      || integer(source.duplicate_value_count) === null || integer(source.duplicate_group_count) === null) return null;
    seen.add(index);
    const expectedValues = bindings[index].values;
    if (expectedValues && source.sha256 !== snapshotHash(expectedValues)) return null;
    hashes.push(source.sha256);
  }
  return hashes;
}

function templateBindingEvidenceMatches(
  verification: Record<string, unknown>,
  bindings: TemplateBindingRequest[],
  valueSourceHashes: string[],
  expectedSourceArtboardIndex: number | null,
  variantCount: number,
  rawArtboardIndices: unknown,
  rawSourceArtboardIndex: unknown,
): Set<number> | null {
  if (!Array.isArray(rawArtboardIndices) || rawArtboardIndices.length !== variantCount
    || !rawArtboardIndices.every((value) => integer(value) !== null)
    || new Set(rawArtboardIndices as number[]).size !== rawArtboardIndices.length
    || integer(rawSourceArtboardIndex) === null || rawArtboardIndices[0] !== rawSourceArtboardIndex
    || (expectedSourceArtboardIndex !== null && rawSourceArtboardIndex !== expectedSourceArtboardIndex)) return null;
  const identities = verification.binding_identities;
  const results = verification.binding_results;
  if (!Array.isArray(identities) || identities.length !== bindings.length
    || !Array.isArray(results) || results.length !== variantCount * bindings.length) return null;
  const sourceHashByBinding = new Map<number, string>();
  for (let index = 0; index < identities.length; index++) {
    const identity = identities[index];
    if (!isRecord(identity) || identity.binding_index !== index || typeof identity.source_uuid !== 'string' || identity.source_uuid.length === 0
      || typeof identity.snapshot_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(identity.snapshot_sha256)
      || (bindings[index].sourceUuid !== undefined && identity.source_uuid !== bindings[index].sourceUuid)) return null;
    if (sourceHashByBinding.has(index)) return null;
    sourceHashByBinding.set(index, identity.snapshot_sha256);
  }
  for (let index = 0; index < bindings.length; index++) if (sourceHashByBinding.get(index) !== valueSourceHashes[index]) return null;
  const pairs = new Set<string>();
  const failedVariants = new Set<number>();
  for (const result of results) {
    if (!isRecord(result) || integer(result.variant_index) === null || integer(result.binding_index) === null
      || integer(result.artboard_index) === null || typeof result.target_uuid !== 'string' || result.target_uuid.length === 0
      || typeof result.contents_matches !== 'boolean' || typeof result.format_matches !== 'boolean') return null;
    const variantIndex = result.variant_index as number;
    const bindingIndex = result.binding_index as number;
    if (variantIndex >= variantCount || bindingIndex >= bindings.length || result.artboard_index !== rawArtboardIndices[variantIndex]) return null;
    const pair = `${variantIndex}:${bindingIndex}`;
    if (pairs.has(pair)) return null;
    pairs.add(pair);
    if (result.contents_matches !== true || result.format_matches !== true) failedVariants.add(variantIndex);
  }
  return pairs.size === variantCount * bindings.length ? failedVariants : null;
}

function templateMismatchVariants(mismatches: unknown[], variantCount: number, bindingCount: number): Set<number> | null {
  const failed = new Set<number>();
  for (const mismatch of mismatches) {
    if (!isRecord(mismatch) || integer(mismatch.variant_index) === null || integer(mismatch.binding_index) === null) return null;
    const variantIndex = mismatch.variant_index as number;
    const bindingIndex = mismatch.binding_index as number;
    if (variantIndex >= variantCount || bindingIndex >= bindingCount) return null;
    failed.add(variantIndex);
  }
  return failed;
}

function snapshotHash(values: string[]): string { return createHash('sha256').update(JSON.stringify(values)).digest('hex'); }
function sameNumberSet(first: Set<number>, second: Set<number>): boolean {
  return first.size === second.size && [...first].every((value) => second.has(value));
}

function classifyTypography(input: unknown, payload: Record<string, unknown>): TrustedTerminalState {
  const details = isRecord(payload.details) ? payload.details : null;
  if (payload.success === false && details?.preflight === 'FAILED_NO_MUTATION') return 'confirmed_not_written';
  if (payload.success !== true || !details) return 'unknown_execution_result';
  const request = typographyRequest(input);
  const requested = positiveInteger(details.requested_count);
  if (!request || !requested || integer(details.updated_count) !== requested || integer(details.failed_count) !== 0 || !emptyArray(payload.failed_objects)) return 'unknown_execution_result';
  if (request.targetIds && (requested !== request.targetIds.size || !sameStringSet(resultStrings(payload.results, 'uuid'), request.targetIds))) return 'unknown_execution_result';
  if (request.allStories && !sequentialStoryIndices(payload.results, requested)) return 'unknown_execution_result';
  if (!Array.isArray(payload.results) || payload.results.length !== requested) return 'unknown_execution_result';
  for (const entry of payload.results) {
    if (!isRecord(entry) || entry.success !== true || !emptyArray(entry.failed_properties) || !emptyArray(entry.unsupported_properties)
      || !Array.isArray(entry.verified_properties) || entry.verified_properties.length === 0
      || entry.verified_properties.some((property) => !isRecord(property) || property.matches !== true)
      || !verifiedPropertiesMatchRequest(entry.verified_properties, request.properties)) return 'unknown_execution_result';
  }
  return 'confirmed_success';
}

function classifyModifyObjects(toolName: string, input: unknown, payload: Record<string, unknown>): TrustedTerminalState {
  const request = modifyRequest(toolName, input);
  const successes = integer(payload.success_count);
  const failures = integer(payload.fail_count);
  const results = payload.results;
  if (!request || successes === null || failures === null || !Array.isArray(results)
    || results.length !== request.operations.length || successes + failures !== request.operations.length) return 'unknown_execution_result';
  const failedObjects = payload.failed_objects;
  if (!Array.isArray(failedObjects) || failedObjects.length !== failures) return 'unknown_execution_result';
  // An index is the only evidence which binds repeated UUID operations to the
  // request order.  Validate it before classifying either complete or partial
  // work; a final DOM state cannot prove which of two sequential requests ran.
  if (!operationResultsMatchRequest(results, request.operations)) return 'unknown_execution_result';
  const resultSuccesses = results.filter((result) => isRecord(result) && result.success === true).length;
  if (resultSuccesses !== successes) return 'unknown_execution_result';
  const verification = isRecord(payload.verification) ? payload.verification : null;
  if (!verification || !batchVerificationMatchesRequest(verification, request.operations.length)) return 'unknown_execution_result';
  if (payload.success === false && successes > 0 && failures > 0
    && failedObjectsMatch(failedObjects, results)
    // A partial state needs positive evidence that at least one mutation did
    // complete. A resolved handler result alone is never sufficient.
    && results.filter((result) => isRecord(result) && result.success === true)
      .every((result) => verifiedModifyResult(result, result.operation_index as number, request.operations[result.operation_index as number]))) {
    return 'known_partial_write';
  }
  if (payload.success !== true || successes !== request.operations.length || failures !== 0 || !emptyArray(failedObjects)) return 'unknown_execution_result';
  if (integer(verification.mismatch_count) !== 0 || !emptyArray(verification.mismatches)) return 'unknown_execution_result';
  for (let index = 0; index < request.operations.length; index++) {
    if (!verifiedModifyResult(results[index], index, request.operations[index])) return 'unknown_execution_result';
  }
  return 'confirmed_success';
}

function batchVerificationMatchesRequest(verification: Record<string, unknown> | null, operationCount: number): boolean {
  return verification !== null
    && integer(verification.requested_operation_count) === operationCount
    && integer(verification.verified_operation_count) === operationCount
    && Array.isArray(verification.mismatches);
}

function operationResultsMatchRequest(results: unknown[], operations: ModifyOperationRequest[]): boolean {
  if (results.length !== operations.length) return false;
  for (let index = 0; index < results.length; index++) {
    const result = results[index];
    if (!isRecord(result) || result.operation_index !== index || result.uuid !== operations[index].uuid || typeof result.success !== 'boolean') return false;
  }
  return true;
}

interface ModifyOperationRequest { uuid: string; properties: Set<string>; }

function modifyRequest(toolName: string, input: unknown): { operations: ModifyOperationRequest[] } | null {
  if (!isRecord(input)) return null;
  const rawOperations = toolName === 'modify_object'
    ? [{ uuid: input.uuid, properties: input.properties }]
    : input.operations;
  if (!Array.isArray(rawOperations) || rawOperations.length === 0) return null;
  const operations: ModifyOperationRequest[] = [];
  for (const operation of rawOperations) {
    if (!isRecord(operation) || typeof operation.uuid !== 'string') return null;
    const properties = modifyPropertyNames(operation.properties);
    if (!properties || properties.size === 0) return null;
    operations.push({ uuid: operation.uuid, properties });
  }
  return { operations };
}

const MODIFY_PROPERTIES = new Set(['contents', 'fill', 'stroke', 'opacity', 'rotation', 'name', 'hidden', 'locked', 'position', 'size', 'font_name', 'font_size', 'rotation_mode']);

function modifyPropertyNames(value: unknown): Set<string> | null {
  if (!isRecord(value)) return null;
  const names = new Set<string>();
  for (const key of Object.keys(value)) if (!MODIFY_PROPERTIES.has(key)) return null;
  if (typeof value.contents === 'string') names.add('contents');
  if (value.fill !== undefined) names.add('fill');
  if (value.stroke !== undefined) {
    if (!isRecord(value.stroke)) return null;
    const hasColor = value.stroke.color !== undefined;
    const hasWidth = typeof value.stroke.width === 'number';
    if (hasColor) names.add('stroke.color');
    if (hasWidth) names.add('stroke.width');
    if (!hasColor && !hasWidth) names.add('stroke');
  }
  if (typeof value.opacity === 'number') names.add('opacity');
  if (typeof value.rotation === 'number') names.add('rotation');
  if (typeof value.name === 'string') names.add('name');
  if (typeof value.hidden === 'boolean') names.add('hidden');
  if (typeof value.locked === 'boolean') names.add('locked');
  if (typeof value.font_name === 'string') names.add('font_name');
  if (typeof value.font_size === 'number') names.add('font_size');
  if (value.position !== undefined) names.add('position');
  if (value.size !== undefined) {
    if (!isRecord(value.size)) return null;
    if (typeof value.size.width === 'number') names.add('size.width');
    if (typeof value.size.height === 'number') names.add('size.height');
  }
  return names;
}

function verifiedModifyResult(result: unknown, index: number, expected: ModifyOperationRequest): boolean {
  if (!isRecord(result) || result.success !== true || result.operation_index !== index || result.uuid !== expected.uuid || !emptyArray(result.errors) || !isRecord(result.verification)) return false;
  const verification = result.verification;
  if (verification.target_uuid !== expected.uuid || !Array.isArray(verification.properties)) return false;
  const entries = verification.properties;
  const names = entries.map((entry) => isRecord(entry) ? entry.property : undefined);
  const expectedNames = new Set(expected.properties);
  expectedNames.add('target_uuid');
  if (!names.every((name) => typeof name === 'string') || new Set(names as string[]).size !== names.length || names.length !== expectedNames.size) return false;
  return entries.every((entry) => isRecord(entry) && entry.matches === true && typeof entry.property === 'string' && expectedNames.has(entry.property));
}

function failedObjectsMatch(failedObjects: unknown[], results: unknown[]): boolean {
  const failedByIndex = new Map<number, string>();
  for (const result of results) if (isRecord(result) && result.success === false && integer(result.operation_index) !== null && typeof result.uuid === 'string') {
    const index = result.operation_index as number;
    if (failedByIndex.has(index)) return false;
    failedByIndex.set(index, result.uuid);
  }
  if (failedByIndex.size !== failedObjects.length) return false;
  const seen = new Set<number>();
  return failedObjects.every((failed) => {
    if (!isRecord(failed) || integer(failed.operation_index) === null || typeof failed.uuid !== 'string') return false;
    const index = failed.operation_index as number;
    if (seen.has(index)) return false;
    seen.add(index);
    return failedByIndex.get(index) === failed.uuid;
  });
}

function classifyDpm(result: unknown): TrustedTerminalState {
  if (!isRecord(result)) return 'unknown_execution_result';
  const payload = result;
  if (payload.ok === true && typeof payload.contextState === 'string' && 'value' in payload) return 'confirmed_success';
  if (payload.ok !== false || !isRecord(payload.error)) return 'unknown_execution_result';
  const error = payload.error;
  if (error.partialMutationPossible === false && typeof error.stage === 'string' && DPM_PREWRITE_STAGES.has(error.stage)) return 'confirmed_not_written';
  return 'unknown_execution_result';
}

function isDpmOperation(toolName: string): boolean { return toolName.startsWith('dpm:'); }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function integer(value: unknown): number | null { return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null; }
function positiveInteger(value: unknown): number | null { const parsed = integer(value); return parsed !== null && parsed > 0 ? parsed : null; }
function emptyArray(value: unknown): boolean { return Array.isArray(value) && value.length === 0; }

function inlineVariantRequest(input: unknown): { bindingCount: number; variantCount: number } | null {
  if (!isRecord(input) || !Array.isArray(input.text_bindings) || input.text_bindings.length === 0) return null;
  let variantCount: number | null = null;
  for (const binding of input.text_bindings) {
    if (!isRecord(binding) || !Array.isArray(binding.values) || binding.values.length === 0 || !binding.values.every((value) => typeof value === 'string')) return null;
    if (variantCount === null) variantCount = binding.values.length;
    if (binding.values.length !== variantCount) return null;
  }
  return variantCount === null ? null : { bindingCount: input.text_bindings.length, variantCount };
}

const CHARACTER_PROPERTIES = new Set([
  'font_family', 'font_style', 'font_name', 'font_size', 'leading', 'auto_leading', 'tracking', 'kerning', 'kerning_method',
  'horizontal_scale', 'vertical_scale', 'baseline_shift', 'rotation', 'capitalization', 'baseline_position', 'underline',
  'strike_through', 'no_break', 'language', 'tsume', 'aki_left', 'aki_right', 'proportional_metrics', 'fill', 'stroke',
  'stroke_weight', 'overprint_fill', 'overprint_stroke', 'ligature', 'discretionary_ligature', 'contextual_ligature', 'fractions',
  'ordinals', 'swash', 'titling', 'connection_forms', 'stylistic_alternates', 'alternate_glyphs', 'figure_style',
]);
const PARAGRAPH_PROPERTIES = new Set([
  'paragraph_alignment', 'first_line_indent', 'left_indent', 'right_indent', 'space_before', 'space_after', 'hyphenation',
  'hyphenate_capitalized_words', 'hyphenate_limit', 'hyphenation_preference', 'hyphenation_zone', 'maximum_consecutive_hyphens',
  'minimum_before_hyphen', 'minimum_after_hyphen', 'minimum_word_length', 'single_word_justification', 'desired_word_spacing',
  'minimum_word_spacing', 'maximum_word_spacing', 'desired_letter_spacing', 'minimum_letter_spacing', 'maximum_letter_spacing',
  'desired_glyph_scaling', 'minimum_glyph_scaling', 'maximum_glyph_scaling', 'every_line_composer', 'auto_leading_amount',
  'leading_type', 'bunri_kinshi', 'kinsoku_order', 'kurikaeshi_moji_shori', 'mojikumi',
]);

function typographyRequest(input: unknown): { targetIds?: Set<string>; allStories: boolean; properties: Set<string> } | null {
  if (!isRecord(input) || (input.script_rules !== undefined && isRecord(input.script_rules) && Object.keys(input.script_rules).length > 0)) return null;
  const properties = new Set<string>();
  for (const [scope, known] of [['character', CHARACTER_PROPERTIES], ['paragraph', PARAGRAPH_PROPERTIES]] as const) {
    if (input[scope] === undefined) continue;
    if (!isRecord(input[scope])) return null;
    for (const key of Object.keys(input[scope])) {
      if (!known.has(key)) return null;
      properties.add(key === 'font_name' || key === 'font_style' || key === 'font_family' ? 'font_family' : key);
    }
  }
  if (properties.size === 0) return null;
  if (Array.isArray(input.uuids) && input.uuids.length > 0 && input.uuids.every((uuid) => typeof uuid === 'string')) {
    const targetIds = new Set(input.uuids);
    return targetIds.size === input.uuids.length ? { targetIds, allStories: false, properties } : null;
  }
  return input.all_stories === true ? { allStories: true, properties } : null;
}

function resultStrings(results: unknown, key: string): Set<string> | null {
  if (!Array.isArray(results)) return null;
  const values = results.map((entry) => isRecord(entry) ? entry[key] : undefined);
  return values.every((value) => typeof value === 'string') ? new Set(values as string[]) : null;
}

function sameStringSet(actual: Set<string> | null, expected: Set<string>): boolean {
  return actual !== null && actual.size === expected.size && [...actual].every((value) => expected.has(value));
}

function sequentialStoryIndices(results: unknown, count: number): boolean {
  if (!Array.isArray(results) || results.length !== count) return false;
  const indices = new Set(results.map((entry) => isRecord(entry) ? entry.story_index : undefined));
  return indices.size === count && [...indices].every((value) => integer(value) !== null && (value as number) < count);
}

function verifiedPropertiesMatchRequest(properties: unknown[], expected: Set<string>): boolean {
  const names = properties.map((property) => isRecord(property) ? property.property : undefined);
  if (!names.every((name) => typeof name === 'string')) return false;
  const actual = new Set(names as string[]);
  if (actual.size !== names.length || ![...expected].every((name) => actual.has(name))) return false;
  const allowed = new Set(expected);
  if (expected.has('leading')) allowed.add('auto_leading');
  return [...actual].every((name) => allowed.has(name));
}
