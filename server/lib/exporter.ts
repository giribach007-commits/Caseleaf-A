import {
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { StructuredAnswer, VerifiedCitation } from '../../shared/types.ts';

function toPdfSafeText(input: string): string {
  return input
    .replace(/₹/g, 'INR ')
    .replace(/[–—]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/•/g, '*')
    .replace(/·/g, '|')
    .replace(/§/g, 'Sec.')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '?');
}

function wrapText(text: string, maxChars: number): string[] {
  const safe = toPdfSafeText(text);
  const paragraphs = safe.split(/\r?\n/);
  const lines: string[] = [];
  for (const para of paragraphs) {
    if (!para.trim()) {
      lines.push('');
      continue;
    }
    const words = para.split(/\s+/);
    let current = '';
    for (const word of words) {
      if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= maxChars) {
        current += ` ${word}`;
      } else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

export async function renderPagesToPdfBuffer(params: {
  title: string;
  subtitle?: string;
  pages: Array<{ pageNumber: number; text: string }>;
}): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  const forest = rgb(0.07, 0.17, 0.13);
  const muted = rgb(0.32, 0.38, 0.35);
  const ink = rgb(0.09, 0.13, 0.11);
  const rule = rgb(0.84, 0.87, 0.85);

  for (const p of params.pages) {
    const page = pdf.addPage([595.28, 841.89]); // A4
    let y = 795;

    page.drawText(toPdfSafeText(params.title).slice(0, 82), {
      x: 50,
      y,
      size: 11,
      font: bold,
      color: forest,
    });
    page.drawText(`Page ${p.pageNumber}`, {
      x: 505,
      y,
      size: 9,
      font: regular,
      color: muted,
    });
    y -= 12;
    page.drawLine({ start: { x: 50, y }, end: { x: 545, y }, thickness: 0.75, color: rule });
    y -= 22;

    if (p.pageNumber === 1 && params.subtitle) {
      page.drawText(toPdfSafeText(params.subtitle).slice(0, 95), {
        x: 50,
        y,
        size: 9,
        font: regular,
        color: muted,
      });
      y -= 20;
    }

    const lines = wrapText(p.text, 84);
    for (const line of lines) {
      if (y < 52) break;
      if (!line) {
        y -= 9;
        continue;
      }
      const isHeading = /^(CLAUSE|SECTION|SCHEDULE|ADDENDUM|MASTER|PART|1\.|2\.|3\.|8\.|14\.)/i.test(line);
      page.drawText(line, {
        x: 50,
        y,
        size: isHeading ? 10.5 : 10,
        font: isHeading ? bold : regular,
        color: isHeading ? forest : ink,
      });
      y -= 15;
    }
  }

  return Buffer.from(await pdf.save());
}

export async function exportResearchToPdf(params: {
  title: string;
  caseTitle: string;
  jurisdiction: string;
  generatedAt: string;
  modeLabel: string;
  structured: StructuredAnswer;
  citations: VerifiedCitation[];
}): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  const forest = rgb(0.11, 0.26, 0.2);
  const gold = rgb(0.69, 0.54, 0.22);
  const ink = rgb(0.08, 0.13, 0.11);
  const muted = rgb(0.32, 0.38, 0.35);

  let page = pdf.addPage([595.28, 841.89]);
  let y = 795;

  const ensureSpace = (needed: number) => {
    if (y - needed < 56) {
      page = pdf.addPage([595.28, 841.89]);
      y = 795;
    }
  };

  const drawWrapped = (
    text: string,
    opts: { size?: number; isBold?: boolean; color?: ReturnType<typeof rgb>; maxChars?: number; indent?: number } = {}
  ) => {
    const size = opts.size ?? 10;
    const lineHeight = size + 5;
    const lines = wrapText(text, opts.maxChars ?? 84);
    for (const line of lines) {
      ensureSpace(lineHeight);
      if (line) {
        page.drawText(line, {
          x: 50 + (opts.indent ?? 0),
          y,
          size,
          font: opts.isBold ? bold : regular,
          color: opts.color ?? ink,
        });
      }
      y -= line ? lineHeight : lineHeight * 0.55;
    }
  };

  drawWrapped('Caseleaf AI — Legal Research Note', { size: 9, isBold: true, color: gold });
  y -= 2;
  drawWrapped(params.title, { size: 17, isBold: true, color: forest, maxChars: 52 });
  drawWrapped(
    `${params.caseTitle} | ${params.jurisdiction} | ${params.generatedAt.slice(0, 10)} | ${params.modeLabel}`,
    { size: 8.5, color: muted, maxChars: 96 }
  );
  y -= 6;
  page.drawLine({ start: { x: 50, y }, end: { x: 545, y }, thickness: 1, color: gold });
  y -= 16;

  drawWrapped('Direct Answer', { size: 12, isBold: true, color: forest });
  drawWrapped(params.structured.directAnswer, { size: 10 });
  y -= 8;

  for (const section of params.structured.sections) {
    ensureSpace(32);
    drawWrapped(section.heading, { size: 12, isBold: true, color: forest });
    if (section.format === 'paragraphs' && section.paragraphs) {
      for (const p of section.paragraphs) {
        drawWrapped(p, { size: 10 });
        y -= 4;
      }
    } else if (section.format === 'list' && section.items) {
      for (const item of section.items) {
        drawWrapped(`- ${item}`, { size: 10, indent: 8, maxChars: 80 });
      }
    } else if (section.format === 'table' && section.tableHeaders && section.tableRows) {
      drawWrapped(section.tableHeaders.join('  |  '), { size: 9.5, isBold: true, color: forest });
      for (const row of section.tableRows) {
        drawWrapped(row.join('  |  '), { size: 9.5, indent: 4, maxChars: 86 });
      }
    }
    y -= 6;
  }

  if (params.structured.claims.length > 0) {
    ensureSpace(32);
    drawWrapped('Verified Claims', { size: 12, isBold: true, color: forest });
    for (const claim of params.structured.claims) {
      const refs = claim.citationRefs.map((r) => `[${r}]`).join(' ');
      drawWrapped(`[${claim.category}] ${claim.statement} ${refs}`.trim(), {
        size: 9.5,
        indent: 8,
        maxChars: 82,
      });
    }
    y -= 6;
  }

  if (params.structured.contraryNotes.length > 0) {
    ensureSpace(28);
    drawWrapped('Contrary or Conflicting Evidence', { size: 11.5, isBold: true, color: forest });
    for (const note of params.structured.contraryNotes) {
      drawWrapped(`- ${note}`, { size: 9.5, indent: 8, maxChars: 80 });
    }
    y -= 6;
  }

  if (params.structured.gapsAndUncertainties.length > 0) {
    ensureSpace(28);
    drawWrapped('Gaps and Uncertainties', { size: 11.5, isBold: true, color: forest });
    for (const gap of params.structured.gapsAndUncertainties) {
      drawWrapped(`- ${gap}`, { size: 9.5, indent: 8, maxChars: 80 });
    }
    y -= 6;
  }

  if (params.citations.length > 0) {
    ensureSpace(36);
    y -= 6;
    page.drawLine({ start: { x: 50, y }, end: { x: 545, y }, thickness: 0.75, color: muted });
    y -= 16;
    drawWrapped('References Appendix', { size: 12, isBold: true, color: forest });
    for (const c of params.citations) {
      const ts = c.timestampStart !== null ? ` | ${formatSeconds(c.timestampStart)}` : '';
      drawWrapped(
        `[${c.refNumber}] ${c.documentTitle} (v${c.versionNumber}, Page ${c.pageNumber}${c.clauseRef ? `, ${c.clauseRef}` : ''}${ts})`,
        { size: 9.5, isBold: true, color: forest }
      );
      drawWrapped(`"${c.quote}"`, { size: 9, color: muted, indent: 12, maxChars: 80 });
      y -= 3;
    }
  }

  drawWrapped(
    'Note: For research assistance only. Verify every cited page, date, amount, and execution status against the original record before filing or advising.',
    { size: 8, color: muted, maxChars: 98 }
  );

  return Buffer.from(await pdf.save());
}

function formatSeconds(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export async function exportResearchToDocx(params: {
  title: string;
  caseTitle: string;
  jurisdiction: string;
  generatedAt: string;
  modeLabel: string;
  structured: StructuredAnswer;
  citations: VerifiedCitation[];
}): Promise<Buffer> {
  const children: Array<Paragraph | Table> = [
    new Paragraph({
      children: [new TextRun({ text: 'Caseleaf AI — Legal Research Note', bold: true, color: '8F6D26', size: 18 })],
      spacing: { after: 80 },
    }),
    new Paragraph({
      text: params.title,
      heading: HeadingLevel.HEADING_1,
      spacing: { after: 100 },
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: `${params.caseTitle} · ${params.jurisdiction} · ${params.generatedAt.slice(0, 10)} · ${params.modeLabel}`,
          color: '51625A',
          size: 18,
        }),
      ],
      spacing: { after: 240 },
    }),
    new Paragraph({
      text: 'Direct Answer',
      heading: HeadingLevel.HEADING_2,
      spacing: { before: 120, after: 80 },
    }),
    new Paragraph({
      text: params.structured.directAnswer,
      spacing: { after: 180 },
    }),
  ];

  for (const section of params.structured.sections) {
    children.push(
      new Paragraph({
        text: section.heading,
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 200, after: 80 },
      })
    );
    if (section.format === 'paragraphs' && section.paragraphs) {
      for (const p of section.paragraphs) {
        children.push(new Paragraph({ text: p, spacing: { after: 120 } }));
      }
    } else if (section.format === 'list' && section.items) {
      for (const item of section.items) {
        children.push(new Paragraph({ text: item, bullet: { level: 0 }, spacing: { after: 60 } }));
      }
    } else if (section.format === 'table' && section.tableHeaders && section.tableRows) {
      const border = { style: BorderStyle.SINGLE, size: 1, color: 'CBD5D0' };
      const rows = [
        new TableRow({
          children: section.tableHeaders.map(
            (h) =>
              new TableCell({
                borders: { top: border, bottom: border, left: border, right: border },
                children: [new Paragraph({ children: [new TextRun({ text: h, bold: true })] })],
              })
          ),
        }),
        ...section.tableRows.map(
          (row) =>
            new TableRow({
              children: row.map(
                (cell) =>
                  new TableCell({
                    borders: { top: border, bottom: border, left: border, right: border },
                    children: [new Paragraph({ text: cell })],
                  })
              ),
            })
        ),
      ];
      children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows }));
    }
  }

  if (params.structured.claims.length > 0) {
    children.push(
      new Paragraph({ text: 'Verified Claims', heading: HeadingLevel.HEADING_2, spacing: { before: 220, after: 80 } })
    );
    for (const claim of params.structured.claims) {
      const refs = claim.citationRefs.map((r) => `[${r}]`).join(' ');
      children.push(
        new Paragraph({
          bullet: { level: 0 },
          children: [
            new TextRun({ text: `[${claim.category}] `, bold: true, color: '1B4332' }),
            new TextRun({ text: `${claim.statement} ` }),
            new TextRun({ text: refs, bold: true, color: '8F6D26' }),
          ],
          spacing: { after: 60 },
        })
      );
    }
  }

  if (params.structured.contraryNotes.length > 0) {
    children.push(
      new Paragraph({
        text: 'Contrary or Conflicting Evidence',
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 200, after: 80 },
      })
    );
    for (const note of params.structured.contraryNotes) {
      children.push(new Paragraph({ text: note, bullet: { level: 0 }, spacing: { after: 60 } }));
    }
  }

  if (params.structured.gapsAndUncertainties.length > 0) {
    children.push(
      new Paragraph({
        text: 'Gaps and Uncertainties',
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 200, after: 80 },
      })
    );
    for (const gap of params.structured.gapsAndUncertainties) {
      children.push(new Paragraph({ text: gap, bullet: { level: 0 }, spacing: { after: 60 } }));
    }
  }

  if (params.citations.length > 0) {
    children.push(
      new Paragraph({
        text: 'References Appendix',
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 240, after: 100 },
      })
    );
    for (const c of params.citations) {
      const ts = c.timestampStart !== null ? ` · ${formatSeconds(c.timestampStart)}` : '';
      children.push(
        new Paragraph({
          children: [
            new TextRun({
              text: `[${c.refNumber}] ${c.documentTitle} (v${c.versionNumber}, Page ${c.pageNumber}${c.clauseRef ? `, ${c.clauseRef}` : ''}${ts})`,
              bold: true,
              color: '1B4332',
            }),
          ],
          spacing: { before: 80, after: 30 },
        })
      );
      children.push(
        new Paragraph({
          children: [new TextRun({ text: `"${c.quote}"`, italics: true, color: '51625A' })],
          spacing: { after: 80 },
        })
      );
    }
  }

  children.push(
    new Paragraph({
      children: [
        new TextRun({
          text: 'Research assistance note: Confirm every citation, date, figure, and signature status against the original record before advising or filing.',
          size: 16,
          color: '51625A',
        }),
      ],
      spacing: { before: 280 },
    })
  );

  const doc = new Document({ sections: [{ children }] });
  return Packer.toBuffer(doc);
}
