/**
 * The Core surface is deliberately classified by an explicit allow-list.  A
 * name prefix is not a security boundary: an unclassified registration makes
 * server construction fail rather than silently obtaining the default policy.
 */
export type CoreToolEffect = 'read' | 'session' | 'ui' | 'export' | 'write' | 'identity';

export interface CoreToolManifestEntry {
  effect: CoreToolEffect;
  /** `find_objects` is a read unless its optional update payload is present. */
  dynamicEffect?: (input: unknown) => CoreToolEffect;
}

function entries(effect: CoreToolEffect, names: readonly string[]): Record<string, CoreToolManifestEntry> {
  return Object.fromEntries(names.map((name) => [name, { effect }]));
}

const read = [
  'list_documents', 'capture_preview', 'get_document_info', 'get_artboards', 'get_layers', 'get_selection', 'list_text_frames',
  'get_text_frame_detail', 'get_typography_metrics', 'observe_artwork', 'get_visual_appearance',
  'get_colors', 'get_path_items', 'get_guidelines', 'get_groups', 'get_effects', 'get_images',
  'get_symbols', 'get_document_structure', 'check_contrast', 'extract_design_tokens',
  'get_overprint_info', 'get_separation_info', 'preflight_check', 'check_text_consistency',
  'list_fonts', 'list_graphic_styles', 'list_text_styles', 'convert_coordinate',
  'illustrator_status', 'reconcile_work_copy',
] as const;

const session = ['set_workflow', 'set_illustrator_version'] as const;
const ui = ['select_objects', 'expand_objects', 'pathfinder_objects', 'fit_artboard_to_selection', 'image_trace_selection'] as const;
const output = ['export', 'export_pdf'] as const;
const identity = ['switch_document', 'create_document', 'open_document', 'close_document', 'save_document', 'create_work_copy'] as const;
const write = [
  'set_typography', 'auto_fit_text', 'repeat_layout', 'replace_item', 'layout_vertical_flow',
  'create_rectangle', 'create_ellipse', 'create_line', 'create_text_frame', 'create_path',
  'modify_object', 'modify_objects', 'set_appearance', 'convert_to_outlines',
  'assign_color_profile', 'place_image', 'place_images', 'import_svg_as_editable',
  'resize_for_variation', 'align_objects', 'replace_color', 'manage_layers',
  'place_color_chips', 'place_style_guide', 'create_crop_marks', 'group_objects',
  'group_object_sets', 'generate_template_variants', 'ungroup_objects', 'duplicate_objects',
  'manage_artboards', 'set_z_order', 'move_to_layer', 'delete_objects',
  'apply_graphic_style', 'manage_swatches', 'apply_text_style', 'create_gradient',
  'manage_linked_images', 'undo', 'manage_datasets', 'place_symbol', 'create_path_text',
  'move_objects', 'rotate_objects', 'scale_objects', 'rename_objects', 'replace_formatted_text',
  'duplicate_active_artboard', 'dpm_save_work_copy',
] as const;

export const CORE_TOOL_MANIFEST: Readonly<Record<string, CoreToolManifestEntry>> = Object.freeze({
  ...entries('read', read),
  ...entries('session', session),
  ...entries('ui', ui),
  ...entries('export', output),
  ...entries('identity', identity),
  ...entries('write', write),
  find_objects: {
    effect: 'read',
    dynamicEffect: (input) => (
      typeof input === 'object' && input !== null && 'set_properties' in input
        && (input as { set_properties?: unknown }).set_properties !== undefined
        ? 'write' : 'read'
    ),
  },
});

export function effectForCoreTool(name: string, input: unknown): CoreToolEffect {
  const entry = CORE_TOOL_MANIFEST[name];
  if (!entry) throw new Error(`CORE_WRITE_GUARD_UNCLASSIFIED_TOOL:${name}`);
  return entry.dynamicEffect?.(input) ?? entry.effect;
}

/** Fail closed during registration when the real MCP surface drifts. */
export function assertCoreToolManifest(registeredToolNames: Iterable<string>): void {
  const registered = new Set(registeredToolNames);
  const manifest = new Set(Object.keys(CORE_TOOL_MANIFEST));
  const missing = [...registered].filter((name) => !manifest.has(name));
  const stale = [...manifest].filter((name) => !registered.has(name));
  if (missing.length || stale.length) {
    throw new Error(`CORE_WRITE_GUARD_MANIFEST_MISMATCH:missing=${missing.sort().join(',')};stale=${stale.sort().join(',')}`);
  }
}
