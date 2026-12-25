import type { BoundingBox, DocCategory, SourceKind } from '../../shared/types.ts';

export interface SampleDocBlueprint {
  key: string;
  title: string;
  fileName: string;
  mimeType: string;
  sourceKind: SourceKind;
  docCategory: DocCategory;
  collectionName: string;
  tags: string[];
  jurisdiction: string;
  documentDate: string;
  generatePdfBinary?: boolean;
  pages: Array<{
    pageNumber: number;
    rawText: string;
    ocrMethod: 'native' | 'gemini_vision' | 'transcription' | 'manual' | 'web' | 'spreadsheet';
    bboxHints?: Array<{ match: string; bbox: BoundingBox }>;
  }>;
}

export const SAMPLE_CASE_META = {
  title: 'Kaveri Agritech Pvt. Ltd. v. Deccan Coldchain Logistics LLP',
  referenceNo: 'ARB.P./2025/0418-FICT',
  jurisdiction: 'Karnataka & Delhi (Commercial Division — Fictional)',
  forum: 'High Court Commercial Division / Arbitration',
  description:
    'Fictional Indian commercial arbitration sample matter featuring deliberate contradictions between a draft Master Cold-Storage Agreement, a noisy scanned Addendum, a claimant legal notice, a reply notice with temperature logs, and a timestamped inspection call transcript.',
  relevantFrom: '2024-03-01',
  relevantTo: '2025-02-28',
};

export const SAMPLE_DOCUMENTS: SampleDocBlueprint[] = [
  {
    key: 'msa',
    title: 'Master Cold-Storage Services Agreement (Draft v2)',
    fileName: 'Master_Cold_Storage_Agreement_Draft_v2.pdf',
    mimeType: 'application/pdf',
    sourceKind: 'upload',
    docCategory: 'agreement',
    collectionName: 'Contracts',
    tags: ['MSA', 'Draft', 'Cold storage', 'Fictional'],
    jurisdiction: 'Karnataka, India',
    documentDate: '2024-03-14',
    generatePdfBinary: true,
    pages: [
      {
        pageNumber: 1,
        ocrMethod: 'native',
        rawText: `KAVERI AGRITECH — DECCAN COLDCHAIN | INTERNAL DRAFT
CONFIDENTIAL - DRAFT

MASTER COLD-STORAGE SERVICES AGREEMENT (FICTIONAL SAMPLE)

This Master Cold-Storage Services Agreement ("Agreement") is dated 14 March 2024 between Kaveri Agritech Pvt. Ltd., having its registered office in Bengaluru, Karnataka ("Client") and Deccan Coldchain Logistics LLP, having its facility at Peenya Industrial Area, Bengaluru ("Service Provider").

Clause 1.1 Scope of Mandatory Services.
The Service Provider shall maintain Chambers C-1 and C-2 at a controlled temperature between 5.0°C and 7.0°C for storage of fresh horticultural produce, including Grade-A pomegranates, subject to power-backup standards under Schedule A.

Clause 2.1 Term.
This Agreement shall commence on 01 April 2024 and continue for a period of twenty-four (24) months unless terminated earlier in accordance with Clause 8.

Page 1 of 4`,
        bboxHints: [
          { match: 'controlled temperature between 5.0', bbox: { x: 0.08, y: 0.42, width: 0.84, height: 0.1 } },
        ],
      },
      {
        pageNumber: 2,
        ocrMethod: 'native',
        rawText: `KAVERI AGRITECH — DECCAN COLDCHAIN | INTERNAL DRAFT
CONFIDENTIAL - DRAFT

Clause 3.1 Base Storage Fees (Mandatory Service).
The monthly base pallet storage fee shall be INR ______ per pallet (to be mutually agreed in Schedule B prior to commercial billing). Schedule B is not attached to this draft.

Clause 3.2 Optional Blast-Freezing Service.
At the Client's written option, the Service Provider may provide rapid blast-freezing at INR 1,800 per metric tonne. This service is optional and not required unless separately requisitioned in writing.

Clause 3.3 Proposed Rebate Target.
The parties note a non-binding proposal to review a 3% volume rebate if quarterly utilisation exceeds 400 pallets.

Page 2 of 4`,
        bboxHints: [
          { match: 'INR ______ per pallet', bbox: { x: 0.08, y: 0.22, width: 0.84, height: 0.11 } },
          { match: 'INR 1,800 per metric tonne', bbox: { x: 0.08, y: 0.4, width: 0.84, height: 0.1 } },
        ],
      },
      {
        pageNumber: 3,
        ocrMethod: 'native',
        rawText: `KAVERI AGRITECH — DECCAN COLDCHAIN | INTERNAL DRAFT
CONFIDENTIAL - DRAFT

Clause 8.1 Termination for Convenience and Cause.
Either party may terminate this Agreement for convenience by issuing ninety (90) days' prior written notice to the other party.

Provided that, in the event of a material temperature breach exceeding four (4) continuous hours that remains uncured after written notice, the Client may terminate for cause upon fifteen (15) days' written notice.

Clause 14.2 Governing Law and Seat of Arbitration.
This Agreement shall be governed by the laws of India. Any dispute arising out of or in connection with this Agreement shall be referred to a sole arbitrator under the Arbitration and Conciliation Act, 1996. The seat and venue of arbitration shall be Bengaluru, Karnataka.

Page 3 of 4`,
        bboxHints: [
          { match: 'ninety (90) days', bbox: { x: 0.08, y: 0.2, width: 0.84, height: 0.09 } },
          { match: 'exceeding four (4) continuous hours', bbox: { x: 0.08, y: 0.34, width: 0.84, height: 0.09 } },
          { match: 'seat and venue of arbitration shall be Bengaluru', bbox: { x: 0.08, y: 0.52, width: 0.84, height: 0.11 } },
        ],
      },
      {
        pageNumber: 4,
        ocrMethod: 'native',
        rawText: `KAVERI AGRITECH — DECCAN COLDCHAIN | INTERNAL DRAFT
CONFIDENTIAL - DRAFT

Clause 15.1 Entire Agreement and Amendment.
No amendment or variation of this Agreement shall be effective unless executed in writing by authorised signatories of both parties.

IN WITNESS WHEREOF, the parties have prepared this unsigned draft for review.

For and on behalf of Kaveri Agritech Pvt. Ltd.
Signature: _______________
Name: [To be inserted]
Date: ___ / ___ / 2024

For and on behalf of Deccan Coldchain Logistics LLP
Signature: _______________
Name: [To be inserted]
Date: ___ / ___ / 2024

Page 4 of 4`,
        bboxHints: [
          { match: 'Signature: _______________', bbox: { x: 0.08, y: 0.38, width: 0.72, height: 0.26 } },
        ],
      },
    ],
  },
  {
    key: 'addendum',
    title: 'Addendum No. 1 & Email Confirmation (Scanned Copy)',
    fileName: 'Addendum_1_Scanned_Copy.pdf',
    mimeType: 'application/pdf',
    sourceKind: 'upload',
    docCategory: 'agreement',
    collectionName: 'Contracts',
    tags: ['Addendum', 'Scanned', 'Contradiction', 'Needs verification'],
    jurisdiction: 'Delhi, India',
    documentDate: '2024-07-09',
    generatePdfBinary: true,
    pages: [
      {
        pageNumber: 1,
        ocrMethod: 'native',
        rawText: `SCANNED BY CAMSCANNER
CONFIDENTIAL - DRAFT
DECCAN COLDCHAIN LOGISTICS LLP — FAX COPY
x ! ;
ADDENDUM NO. 1 (FICTIONAL SCAN SIMULATION)
Dated: 09 July 2024

1. Security Deposit.
The refundable security deposit for Chamber C-2 is noted as Rs. 1?,40,000 [illegible digit in original scan] to be held by Mr. R#mesh Kulkarni (Operations).

2. Amendment to Termination Notice.
Notwithstanding Clause 8.1 of the draft Agreement, notice for termination for convenience is reduced to thirty (30) days' written notice.

3. Target Uptime.
The facility shall aim for an operational temperature uptime target of 99.5% per quarter. This figure is stated as a service target and not an absolute warranty.
~~~~~~~
Page 1 of 2`,
        bboxHints: [
          { match: 'Rs. 1?,40,000', bbox: { x: 0.08, y: 0.28, width: 0.84, height: 0.1 } },
          { match: 'thirty (30) days', bbox: { x: 0.08, y: 0.44, width: 0.84, height: 0.1 } },
        ],
      },
      {
        pageNumber: 2,
        ocrMethod: 'native',
        rawText: `SCANNED BY CAMSCANNER
CONFIDENTIAL - DRAFT
DECCAN COLDCHAIN LOGISTICS LLP — FAX COPY

4. Revised Arbitration Seat.
For convenience of the investor group, the seat of arbitration shall be New Delhi, and courts at New Delhi shall exercise supervisory jurisdiction.

5. Forwarding Email Note (09 July 2024, 18:14 IST).
From: ops@deccan-coldchain.example
"Please review Addendum 1. We have stamped our copy pending confirmation from your Bengaluru legal team."

Sd/-
[stamp]
For Deccan Coldchain Logistics LLP
~~~~~~~
Page 2 of 2`,
        bboxHints: [
          { match: 'seat of arbitration shall be New Delhi', bbox: { x: 0.08, y: 0.22, width: 0.84, height: 0.11 } },
        ],
      },
    ],
  },
  {
    key: 'notice',
    title: 'Legal Notice dated 14 November 2024 (Claimant)',
    fileName: 'Legal_Notice_Claimant_14Nov2024.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    sourceKind: 'upload',
    docCategory: 'case_record',
    collectionName: 'Pleadings & Notices',
    tags: ['Legal notice', 'Claimant', 'Allegations'],
    jurisdiction: 'Karnataka, India',
    documentDate: '2024-11-14',
    pages: [
      {
        pageNumber: 1,
        ocrMethod: 'native',
        rawText: `LEGAL NOTICE — WITHOUT PREJUDICE (FICTIONAL)
Dated: 14 November 2024

Issued on behalf of: Kaveri Agritech Pvt. Ltd. (Claimant)
To: Deccan Coldchain Logistics LLP (Respondent)

1. Alleged Cold-Room Failure.
Our client alleges that on 18 October 2024, cooling in Chamber C-2 failed between 02:00 hours and 13:00 hours (a continuous period of eleven (11) hours), causing internal temperature to rise to 19.4°C.

2. Alleged Loss and Damages Claimed.
Our client claims that 12.5 metric tonnes of export-grade Grade-A pomegranates spoiled as a direct result, and demands compensation of INR 18,75,000 under Section 73 of the Indian Contract Act, 1872.

3. Invocation of Termination for Cause.
Relying on the proviso to Clause 8.1, our client asserts a right to terminate upon 15 days' notice and further alleges an unauthorised rate demand of INR 1,450 per pallet despite Schedule B remaining blank.`,
      },
    ],
  },
  {
    key: 'reply',
    title: 'Reply Notice & IoT Temperature Log Summary',
    fileName: 'Reply_Notice_and_Temp_Log.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    sourceKind: 'upload',
    docCategory: 'spreadsheet',
    collectionName: 'Pleadings & Notices',
    tags: ['Reply notice', 'IoT log', 'Respondent', 'Denial'],
    jurisdiction: 'Karnataka, India',
    documentDate: '2024-11-29',
    pages: [
      {
        pageNumber: 1,
        ocrMethod: 'spreadsheet',
        rawText: `Schedule REPLY_SUMMARY (Dated 29 November 2024 — Fictional)

Deccan Coldchain Logistics LLP denies that Chamber C-2 suffered an 11-hour cooling outage on 18 October 2024. The Respondent states that following a BESCOM grid trip at 02:15 hours on 18 October 2024, backup diesel generator DG-2 restored normal cooling at 04:55 hours — a duration of 2 hours 40 minutes, which does not exceed the 4-hour proviso in Clause 8.1.

The Respondent further states that on 19 October 2024, Sensor S-2 underwent a scheduled 5-hour calibration window (10:00 to 15:00 hours), during which readings spiked artificially on the dashboard. The Respondent denies liability for INR 18,75,000 and asserts that any dispute must be seated in New Delhi under Addendum No. 1.

Schedule IOT_LOG_EXTRACTS

Timestamp (IST) | Chamber | Recorded Temp | Respondent Note
18-Oct-2024 02:00 | C-2 | 6.1°C | Normal grid power
18-Oct-2024 02:15 | C-2 | 6.4°C | BESCOM grid outage reported
18-Oct-2024 04:55 | C-2 | 7.2°C | Respondent states DG-2 restored cooling
18-Oct-2024 09:30 | C-2 | [No reading logged] | Gap in exported CSV
19-Oct-2024 10:00 | C-2 | 19.1°C | Marked as sensor calibration window`,
      },
    ],
  },
  {
    key: 'transcript',
    title: 'Inspection Call Recording Transcript (20 Oct 2024)',
    fileName: 'Inspection_Call_Transcript_20Oct2024.txt',
    mimeType: 'text/plain',
    sourceKind: 'media',
    docCategory: 'transcript',
    collectionName: 'Evidence & Audio',
    tags: ['Transcript', 'Audio', 'Timestamps', 'Contradiction'],
    jurisdiction: 'Karnataka, India',
    documentDate: '2024-10-20',
    pages: [
      {
        pageNumber: 1,
        ocrMethod: 'transcription',
        rawText: `TRANSCRIPT — JOINT INSPECTION CALL (FICTIONAL SAMPLE)
Date: 20 October 2024 | Speakers: Ananya Rao (Kaveri Quality Lead), Suresh Nair (Peenya Facility Supervisor)

[00:00:12] Ananya Rao: Suresh, we saw the dashboard alert from 18 October. Can you confirm how long Chamber C-2 stayed warm?

[00:00:48] Suresh Nair: Madam, grid went off around 2:15 AM. DG-2 came on before 5:00 AM, so initially it started cooling down.

[00:01:36] Suresh Nair: However, DG-2 tripped twice later that same morning — around 6:30 AM and again near 9:10 AM — because of a coolant valve issue. We did not have a spare valve until roughly 12:15 PM, so Chamber C-2 did not hold below 7°C continuously.

[00:02:29] Ananya Rao: What about the pallets of Grade-A pomegranates near the door?

[00:02:58] Suresh Nair: Around eight pallets felt warm to touch. The remaining pallets were at the back near the diffuser; I have not verified whether all 12.5 metric tonnes are damaged. Also, on 19 October the technician did run a calibration check between 10 AM and 3 PM.`,
      },
    ],
  },
];

export const SAMPLE_WEB_SOURCES = [
  {
    url: 'https://indianlaw-reference.example/contract-act-1872/sections-73-74',
    title: 'Sections 73 & 74 — Indian Contract Act, 1872 (Reference Note)',
    approvalStatus: 'approved' as const,
    docCategory: 'legislation' as const,
    extractedText: `REFERENCE NOTE — INDIAN CONTRACT ACT, 1872 (FICTIONAL SNAPSHOT FOR TESTING)

Section 73 — Compensation for loss or damage caused by breach of contract.
When a contract has been broken, the party who suffers by such breach is entitled to receive, from the party who has broken the contract, compensation for any loss or damage caused to them thereby, which naturally arose in the usual course of things from such breach, or which the parties knew, when they made the contract, to be likely to result from the breach of it.
Such compensation is not to be given for any remote and indirect loss or damage sustained by reason of the breach.

Explanation. In estimating the loss or damage arising from a breach of contract, the means which existed of remedying the inconvenience caused by the non-performance of the contract must be taken into account.

Section 74 — Compensation for breach of contract where penalty stipulated for.
Where a contract specifies a sum to be paid on breach or contains a stipulation by way of penalty, the complaining party is entitled to receive reasonable compensation not exceeding the amount so named, whether or not actual damage is proved, subject to proof principles established by Indian courts.`,
  },
  {
    url: 'https://indianlaw-reference.example/arbitration-act-1996/section-20-seat-venue',
    title: 'Section 20 — Place of Arbitration (Pending Approval Snapshot)',
    approvalStatus: 'pending' as const,
    docCategory: 'legislation' as const,
    extractedText: `PENDING REFERENCE NOTE — ARBITRATION AND CONCILIATION ACT, 1996

Section 20(1): The parties are free to agree on the place of arbitration.
Section 20(2): Failing any agreement referred to in sub-section (1), the place of arbitration shall be determined by the arbitral tribunal having regard to the circumstances of the case, including the convenience of the parties.
Note: This snapshot is pending approval and must NOT be cited in answers until a user approves it.`,
  },
];
