import { AlertTriangle, FileText, Globe, Headphones, Scale } from 'lucide-react';
import type { StructuredAnswer, VerifiedCitation } from '../../shared/types';
import { claimCategoryLabel, formatTimestamp } from '../lib/api';

interface StructuredAnswerViewProps {
  structured: StructuredAnswer;
  citations: VerifiedCitation[];
  onOpenCitation: (citation: VerifiedCitation) => void;
  compact?: boolean;
}

export function StructuredAnswerView({
  structured,
  citations,
  onOpenCitation,
  compact = false,
}: StructuredAnswerViewProps) {
  const citationMap = new Map(citations.map((c) => [c.refNumber, c]));

  const renderRefButton = (refNum: number) => {
    const cite = citationMap.get(refNum);
    if (!cite) return null;
    return (
      <button
        key={refNum}
        type="button"
        onClick={() => onOpenCitation(cite)}
        title={`${cite.documentTitle} · Page ${cite.pageNumber}`}
        className="inline-flex items-center align-baseline mx-0.5 px-1.5 py-0.5 text-[11px] font-mono tabular-nums font-medium text-[#7B5D1F] bg-[#FBF7EC] hover:bg-[#F2E5C4] border border-[#E2CFA0] rounded transition-colors"
      >
        {refNum}
      </button>
    );
  };

  const renderTextWithInlineRefs = (text: string) => {
    const parts = text.split(/(\[\d+\])/g);
    return parts.map((part, i) => {
      const m = part.match(/^\[(\d+)\]$/);
      if (m) {
        const num = Number(m[1]);
        if (citationMap.has(num)) return <span key={i}>{renderRefButton(num)}</span>;
      }
      return <span key={i}>{part}</span>;
    });
  };

  return (
    <div className={`space-y-${compact ? '3.5' : '5'} text-[14.5px] leading-[1.68] text-[#14221C]`}>
      {structured.greeting && (
        <p className="text-[#4E6058] text-sm">{structured.greeting}</p>
      )}

      <p className="text-[15px] leading-[1.7] text-[#14221C] font-normal">
        {renderTextWithInlineRefs(structured.directAnswer)}
      </p>

      {structured.sections.map((section, idx) => (
        <section key={`${section.heading}-${idx}`} className="space-y-2.5 pt-1">
          <h4 className="font-display text-[17px] font-medium text-[#122B21]">
            {section.heading}
          </h4>

          {section.format === 'paragraphs' && section.paragraphs && (
            <div className="space-y-2.5">
              {section.paragraphs.map((p, pIdx) => (
                <p key={pIdx} className="text-[#1F312A]">
                  {renderTextWithInlineRefs(p)}
                </p>
              ))}
            </div>
          )}

          {section.format === 'list' && section.items && (
            <ul className="space-y-1.5 pl-4 list-disc marker:text-[#B08938]">
              {section.items.map((item, iIdx) => (
                <li key={iIdx} className="text-[#1F312A] pl-1">
                  {renderTextWithInlineRefs(item)}
                </li>
              ))}
            </ul>
          )}

          {section.format === 'table' && section.tableHeaders && section.tableRows && (
            <div className="overflow-x-auto border border-[#DDE4DF] rounded-lg bg-white">
              <table className="w-full text-left border-collapse text-xs sm:text-[13px]">
                <thead>
                  <tr className="bg-[#F3F6F4] border-b border-[#DDE4DF] text-[#122B21]">
                    {section.tableHeaders.map((h, hIdx) => (
                      <th key={hIdx} className="py-2.5 px-3 font-semibold whitespace-nowrap">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAEFEA]">
                  {section.tableRows.map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-[#FAFBF9]">
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className="py-2.5 px-3 text-[#1F312A] align-top tabular-nums">
                          {renderTextWithInlineRefs(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ))}

      {structured.claims.length > 0 && (
        <section className="space-y-2 pt-2 border-t border-[#EAEFEA]">
          <h4 className="text-xs font-semibold text-[#4E6058]">
            Grounded findings ({structured.claims.length})
          </h4>
          <ul className="space-y-2.5">
            {structured.claims.map((claim) => {
              const meta = claimCategoryLabel(claim.category);
              return (
                <li key={claim.id} className="text-[13.5px] leading-relaxed text-[#1F312A]">
                  <span className={`font-medium ${meta.tone}`}>{meta.label}</span>
                  <span className="mx-1.5 text-[#8A9A92]" aria-hidden="true">
                    ·
                  </span>
                  <span>{claim.statement}</span>
                  {claim.citationRefs.length > 0 && (
                    <span className="ml-1">{claim.citationRefs.map((r) => renderRefButton(r))}</span>
                  )}
                  {claim.uncertain && (
                    <span className="ml-1.5 text-xs text-[#8F6400]">(needs verification)</span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {structured.contraryNotes.length > 0 && (
        <section className="p-3.5 bg-[#FDF6F6] border border-[#EED3D5] rounded-lg space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#842029]">
            <Scale className="w-3.5 h-3.5 shrink-0" />
            <span>Contrary or conflicting passages</span>
          </div>
          <ul className="space-y-1 text-[13px] text-[#4C1D22] pl-4 list-disc">
            {structured.contraryNotes.map((note, idx) => (
              <li key={idx}>{renderTextWithInlineRefs(note)}</li>
            ))}
          </ul>
        </section>
      )}

      {structured.gapsAndUncertainties.length > 0 && (
        <section className="p-3.5 bg-[#FBF7EC] border border-[#E5D4A9] rounded-lg space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#7B5D1F]">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>Gaps, uncertainties &amp; verification notes</span>
          </div>
          <ul className="space-y-1 text-[13px] text-[#4E3B14] pl-4 list-disc">
            {structured.gapsAndUncertainties.map((gap, idx) => (
              <li key={idx}>{gap}</li>
            ))}
          </ul>
        </section>
      )}

      {citations.length > 0 && (
        <section className="pt-2 border-t border-[#EAEFEA] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-[#4E6058]">
              References ({citations.length})
            </h4>
            {structured.verificationSummary && structured.verificationSummary.omitted > 0 && (
              <span className="text-xs text-[#8F6400] tabular-nums">
                {structured.verificationSummary.omitted} unverified claim omitted
                {structured.verificationSummary.retried ? ' after retry' : ''}
              </span>
            )}
          </div>
          <div className="grid sm:grid-cols-2 gap-2">
            {citations.map((cite) => {
              const Icon =
                cite.sourceKind === 'web_snapshot'
                  ? Globe
                  : cite.sourceKind === 'media'
                    ? Headphones
                    : FileText;
              const ts = cite.timestampStart !== null ? ` · ${formatTimestamp(cite.timestampStart)}` : '';
              return (
                <button
                  key={`${cite.refNumber}-${cite.chunkId}`}
                  type="button"
                  onClick={() => onOpenCitation(cite)}
                  className="text-left p-2.5 bg-[#FAFBF9] hover:bg-[#F2F6F3] border border-[#DDE4DF] rounded-lg transition-colors group"
                >
                  <div className="flex items-center gap-2 text-xs text-[#122B21] font-medium">
                    <span className="font-mono tabular-nums text-[#7B5D1F]">[{cite.refNumber}]</span>
                    <Icon className="w-3.5 h-3.5 text-[#51625A] shrink-0" />
                    <span className="truncate group-hover:underline">{cite.documentTitle}</span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-[#5E7068] truncate tabular-nums">
                    v{cite.versionNumber} · Page {cite.pageNumber}
                    {cite.clauseRef ? ` · ${cite.clauseRef}` : ''}
                    {ts}
                  </p>
                </button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
