import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { executeJsx } from '../../executor/jsx-runner.js';
import { formatToolResult } from '../tool-executor.js';
import {
  coordinateSystemSchema,
  resolveCoordinateSystem,
} from '../session.js';
import { TYPOGRAPHY_READ_JSX } from '../typography-read.js';
import { READ_ANNOTATIONS } from '../modify/shared.js';
/**
 * get_text_frame_detail — テキストフレームの詳細情報取得
 * @see https://ai-scripting.docsforadobe.dev/jsobjref/TextFrameItem/ — contents, textRanges, paragraphs
 * @see https://ai-scripting.docsforadobe.dev/jsobjref/CharacterAttributes/ — size, textFont, tracking, Tsume, etc.
 *
 * ParagraphAttributes uses autoLeadingAmount / leadingType; CharacterAttributes
 * owns per-character leading / autoLeading.  This detail tool does not invent
 * the latter on a paragraph object; use get_typography_metrics for batch-safe
 * canonical typography metrics.
 */
export const textFrameDetailJsx = `
var preflight = preflightChecks();
if (preflight) writeResultFile(RESULT_PATH, preflight);
else try {
  ${TYPOGRAPHY_READ_JSX}
  var params=readParamsFile(PARAMS_PATH), doc=app.activeDocument;
  var coord=params.coordinate_system || "artboard-web", uuid=params.uuid;
  var resolved=makeReadIdentityLookup(doc)(uuid), tf=resolved.item;
  if (!tf || tf.typename !== "TextFrame") {
    writeResultFile(RESULT_PATH,{error:true,message:"No text frame found matching UUID: "+uuid,code:resolved.code});
  } else {
    var stats=dpmTypographyDiagnostics(), readFont=dpmFontReader(stats);
    var rawBounds=tf.geometricBounds, artboard=getArtboardIndexForItem(tf,rawBounds);
    var rect=coord === "artboard-web" ? getArtboardRectByIndex(artboard) : null;
    var bounds=getBounds(tf,coord,rect,rawBounds);
    var paragraphFields=[
      ["autoLeadingAmount","autoLeadingAmount",dpmNumber],["leadingType","leadingType",dpmLeadingType],
      ["firstLineIndent","firstLineIndent",dpmNumber],["leftIndent","leftIndent",dpmNumber],["rightIndent","rightIndent",dpmNumber],
      ["spaceBefore","spaceBefore",dpmNumber],["spaceAfter","spaceAfter",dpmNumber],
      ["justification","justification",dpmJustify],["hyphenation","hyphenation",dpmBoolean]
    ];
    var characterFields=[
      ["fontSize","size",dpmNumber],["color","fillColor",dpmColor],["tracking","tracking",dpmNumber],
      ["kerningMethod","kerningMethod",dpmKern],["akiLeft","akiLeft",dpmNumber],["akiRight","akiRight",dpmNumber],
      ["tsume","Tsume",dpmNumber],["proportionalMetrics","proportionalMetrics",dpmBoolean],
      ["baselineShift","baselineShift",dpmNumber],["horizontalScale","horizontalScale",dpmNumber],
      ["verticalScale","verticalScale",dpmNumber],["rotation","rotation",dpmNumber],
      ["leading","leading",dpmNumber],["autoLeading","autoLeading",dpmBoolean]
    ];
    function annotate(info) {
      var states={};
      for (var key in info) {
        if (info[key] == null) { info[key]=null; states[key]="UNAVAILABLE"; }
        else states[key]="UNIFORM";
      }
      info.field_status=states;
      return info;
    }
    var paragraphs=dpmReadValue(tf,"paragraphs"), paraCount=dpmNumber(dpmReadValue(paragraphs,"length")), paraAttrs=[];
    for (var pi=0; pi<paraCount; pi++) {
      var para=dpmReadValue(paragraphs,pi), pa=dpmReadValue(para,"paragraphAttributes");
      var info=dpmTypographyFields(pa,paragraphFields);
      info.text=dpmString(dpmReadValue(para,"contents"));
      info.paragraphStyle=dpmString(dpmReadValue(dpmReadValue(pa,"paragraphStyle"),"name"));
      paraAttrs.push(annotate(info));
    }
    var chars=dpmReadValue(tf,"characters"), count=dpmNumber(dpmReadValue(chars,"length"));
    var runs=[], lastKey=null, current=null, kerningPairs=[], previousPair=null;
    for (var ci=0; ci<count; ci++) {
      var ch=dpmReadCharacter(chars,ci,stats), ca=dpmReadValue(ch,"characterAttributes");
      var contents=dpmString(dpmReadValue(ch,"contents"));
      var info=dpmTypographyFields(ca,characterFields), font=readFont(ca,false);
      info.fontFamily=font ? font.font_family : null;
      info.fontStyle=font ? font.font_style : null;
      info.fontName=font ? font.font_name : null;
      annotate(info);
      info.field_status.text=contents === undefined ? "UNAVAILABLE" : "UNIFORM";
      var key=jsonStringify(info);
      if (current && key === lastKey) current.text+=contents || "";
      else {
        current=info; current.text=contents || ""; current.start=ci;
        runs.push(current); lastKey=key;
      }
      current.end=ci+1;
      if (previousPair) previousPair.right=contents === undefined ? null : contents;
      var value=dpmNumber(dpmReadValue(ch,"kerning"));
      previousPair=null;
      if (value !== undefined) {
        previousPair={index:ci,left:contents === undefined ? null : contents,right:"",value:value};
        kerningPairs.push(previousPair);
      }
    }
    var overflow=dpmOverflow(tf);
    var payload={
      uuid:uuid,identity_status:readItemIdentity(tf).identity_status,contents:tf.contents,
      x:bounds.x,y:bounds.y,width:bounds.width,height:bounds.height,
      textKind:getTextKind(tf),zIndex:getZIndex(tf),artboardIndex:artboard,coordinateSystem:coord,
      characterRuns:runs,kerningPairs:kerningPairs,paragraphAttributes:paraAttrs,
      characterCount:count,paragraphCount:paraCount,has_text_overflow:overflow.value,overflow_source:overflow.source,
      field_status:{has_text_overflow:overflow.value === undefined ? "UNAVAILABLE" : "UNIFORM"},
      manual_kerning_status:kerningPairs.length ? "OBSERVED_PAIRS" : "NO_READABLE_MANUAL_PAIRS",
      read_stats:stats
    };
    writeResultFile(RESULT_PATH,payload);
  }
} catch (e) {
  writeResultFile(RESULT_PATH,{error:true,message:"Failed to get text frame detail: "+e.message,line:e.line});
}
`;

export function register(server: McpServer): void {
  server.registerTool(
    'get_text_frame_detail',
    {
      title: 'Get Text Frame Detail',
      description:
        'Get one text frame’s detailed per-character runs (font, tracking, akiLeft/akiRight, tsume, proportionalMetrics), manual kerning pairs (1/1000 em), and paragraph attributes. Paragraph autoLeadingAmount/leadingType are reported from ParagraphAttributes; character leading/autoLeading belong to CharacterAttributes. Use get_typography_metrics for one-call batch metrics.',
      inputSchema: {
        uuid: z.string().describe('UUID of the target text frame'),
        coordinate_system: coordinateSystemSchema,
      },
      annotations: READ_ANNOTATIONS,
    },
    async (params) => {
      const resolvedParams = { ...params, coordinate_system: await resolveCoordinateSystem(params.coordinate_system) };
      const result = (await executeJsx(textFrameDetailJsx, resolvedParams)) as Record<string, unknown>;

      if (result.error) {
        return formatToolResult(result);
      }

      // --- CSS ヒント付与 & サマリ生成 ---
      const runs = (result.characterRuns ?? []) as Array<Record<string, unknown>>;
      const kerningPairs = (result.kerningPairs ?? []) as Array<Record<string, unknown>>;
      const cssRules: string[] = [];
      const notes: string[] = [];

      for (const run of runs) {
        const css: Record<string, string> = {};

        const tracking = run.tracking as number;
        if (typeof tracking === 'number' && tracking !== 0) {
          css['letter-spacing'] = `${(tracking / 1000).toFixed(3)}em`;
        }

        const tsume = run.tsume as number;
        const propMetrics = run.proportionalMetrics as boolean;
        const featureFlags: string[] = [];
        if (tsume > 0) featureFlags.push('"palt"');
        if (propMetrics) featureFlags.push('"palt"');
        if (featureFlags.length > 0) {
          css['font-feature-settings'] = [...new Set(featureFlags)].join(', ');
        }

        const baselineShift = run.baselineShift as number;
        if (typeof baselineShift === 'number' && baselineShift !== 0) {
          css['vertical-align'] = `${baselineShift}pt`;
        }

        const hScale = run.horizontalScale as number;
        const vScale = run.verticalScale as number;
        const rotation = run.rotation as number;
        const transforms: string[] = [];
        if (typeof hScale === 'number' && typeof vScale === 'number' && (hScale !== 100 || vScale !== 100)) {
          transforms.push(`scale(${(hScale / 100).toFixed(2)}, ${(vScale / 100).toFixed(2)})`);
        }
        if (typeof rotation === 'number' && rotation !== 0) {
          transforms.push(`rotate(${rotation}deg)`);
        }
        if (transforms.length > 0) {
          css['transform'] = transforms.join(' ');
        }

        const kernType = run.kerningMethod as string;
        if (kernType === 'none') {
          css['font-kerning'] = 'none';
        } else if (kernType === 'optical' || kernType === 'metrics' || kernType === 'auto') {
          css['font-kerning'] = 'auto';
        }

        if (Object.keys(css).length > 0) {
          run.cssHints = css;
        }
      }

      // --- 自然言語サマリを生成 ---
      // フォント情報
      const fontSet = new Set(runs.filter(r => r.fontFamily).map(r => [r.fontFamily, r.fontStyle].filter(Boolean).join(' ')));
      const fontSize = runs[0]?.fontSize as number | null | undefined;
      if (runs[0]?.fontFamily) cssRules.push(`font-family: "${runs[0].fontFamily}", sans-serif`);
      if (typeof fontSize === 'number') cssRules.push(`font-size: ${fontSize}pt`);

      // tracking → letter-spacing
      const trackingVal = runs.length > 0 ? (runs[0].tracking as number) : 0;
      if (typeof trackingVal === 'number' && trackingVal !== 0) {
        cssRules.push(`letter-spacing: ${(trackingVal / 1000).toFixed(3)}em`);
      }

      // kerning method
      const kernMethod = runs.length > 0 ? (runs[0].kerningMethod as string) : 'auto';
      if (kernMethod === 'auto' || kernMethod === 'optical' || kernMethod === 'metrics') {
        cssRules.push('font-kerning: auto');
      }

      // kerning pairs サマリ
      if (kerningPairs.length > 0) {
        const pairDescs = kerningPairs.map(
          (p) => `"${p.left}${p.right}" ${(p.value as number) > 0 ? '+' : ''}${p.value as number}`,
        );
        notes.push(
          `手動カーニング (${kerningPairs.length}箇所): ${pairDescs.join(', ')}。` +
            'Web再現するには各文字を<span>で囲み個別にletter-spacingを設定。',
        );
      } else {
        notes.push('読み取れる手動カーニング値はありません。');
      }

      // 文字単位の特殊設定を検出
      if (runs.length > 1) {
        const diffs: string[] = [];
        for (const run of runs) {
          const parts: string[] = [];
          if (typeof run.horizontalScale === 'number' && typeof run.verticalScale === 'number' && (run.horizontalScale !== 100 || run.verticalScale !== 100)) {
            parts.push(`transform: scale(${((run.horizontalScale as number) / 100).toFixed(2)}, ${((run.verticalScale as number) / 100).toFixed(2)})`);
          }
          if (typeof run.baselineShift === 'number' && run.baselineShift !== 0) {
            parts.push(`ベースラインシフト: ${run.baselineShift}pt`);
          }
          if (typeof run.rotation === 'number' && run.rotation !== 0) {
            parts.push(`回転: ${run.rotation}°`);
          }
          if (parts.length > 0) {
            diffs.push(`"${(run.text as string).substring(0, 20)}" → ${parts.join(', ')}`);
          }
        }
        if (diffs.length > 0) {
          notes.push(`文字単位の個別設定: ${diffs.join('; ')}`);
        }
      }

      // tsume / proportionalMetrics
      const hasTsume = runs.some((r) => (r.tsume as number) > 0);
      const hasPropMetrics = runs.some((r) => r.proportionalMetrics === true);
      if (hasTsume || hasPropMetrics) {
        cssRules.push('font-feature-settings: "palt"');
        notes.push('プロポーショナルメトリクスまたはツメが有効。CSSではfont-feature-settings: "palt"で再現。');
      }

      // paragraphs
      const paras = (result.paragraphAttributes ?? []) as Array<Record<string, unknown>>;
      if (paras.length > 0) {
        const para = paras[0];
        if (para.justification && para.justification !== 'left') {
          cssRules.push(`text-align: ${para.justification}`);
        }
        const leading = para.leading as number;
        if (leading > 0 && typeof fontSize === 'number' && fontSize > 0) {
          cssRules.push(`line-height: ${(leading / fontSize).toFixed(2)}`);
        }
      }

      // --- プレーンテキストのサマリを生成（Claude が最初に読むブロック） ---
      const summaryLines: string[] = [];
      summaryLines.push(`■ テキスト: "${(result.contents as string).replace(/\r/g, '\\n').substring(0, 60)}"`);
      summaryLines.push(`■ フォント: ${[...fontSet].join(', ') || '取得不可'} / ${typeof fontSize === 'number' ? fontSize + 'pt' : '取得不可'}`);
      summaryLines.push('');
      summaryLines.push('【CSS再現ルール】');
      for (const rule of cssRules) {
        summaryLines.push(`  ${rule};`);
      }

      if (kerningPairs.length > 0) {
        summaryLines.push('');
        summaryLines.push(`【手動カーニング: ${kerningPairs.length}箇所】`);
        summaryLines.push('  Web再現するには各文字を<span>で囲み個別にletter-spacingを設定。');
        summaryLines.push('  値の単位は1/1000em。');
        for (const p of kerningPairs) {
          const v = p.value as number;
          summaryLines.push(`  "${p.left}${p.right}": ${v > 0 ? '+' : ''}${v} → letter-spacing: ${(v / 1000).toFixed(3)}em`);
        }
      } else {
        summaryLines.push('');
        summaryLines.push('【カーニング】');
        summaryLines.push('  読み取れる手動カーニング値はありません。');
      }

      for (const note of notes) {
        if (!note.startsWith('手動カーニング')) {
          summaryLines.push('');
          summaryLines.push(`【注意】 ${note}`);
        }
      }

      return {
        content: [
          { type: 'text', text: summaryLines.join('\n') },
          { type: 'text', text: JSON.stringify(result, null, 2) },
        ],
      };
    },
  );
}
