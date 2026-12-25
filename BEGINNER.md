# Caseleaf AI — Beginner Setup & Deployment Guide

Welcome to **Caseleaf AI**, a private legal research workspace tailored for Indian lawyers and law students. This guide explains every step in plain language.

---

## 1. Two ways Caseleaf AI runs

1. **Preview mode (no keys needed):**
   If you have not added Supabase or Gemini keys yet, the app still starts and lets you explore a private local workspace with a fictional Indian sample case (*Kaveri Agritech Pvt. Ltd. v. Deccan Coldchain Logistics LLP*). You can test uploads, noisy scan cleaning, local keyword search, citations, the PDF viewer, reports, and PDF/DOCX exports right away.
   - Data in preview mode is stored only in server memory (or a local `.caseleaf-data/` folder while running locally) and is **not** meant for real client files.
   - Without `GEMINI_API_KEY`, Gemini answers will honestly say the model is unavailable and offer **Local search** separately.

2. **Live mode (with Supabase + Gemini):**
   Once you add the four environment variables below, Caseleaf AI switches automatically to real Supabase email accounts, PostgreSQL with `pgvector` search, private file storage with expiring links, row-level security, and live Gemini analysis/OCR/transcription/embeddings.

---

## 2. Step-by-step: Set up Supabase (database, login, and private files)

1. Go to [supabase.com](https://supabase.com), create a free account, and click **New project**.
2. Pick a region close to India (for example, **Mumbai — ap-south-1**). Choose a strong database password and save it in a password manager.
3. Wait about 2 minutes for the project to finish creating.
4. **Create the tables, vector search, and security rules:**
   - Open **SQL Editor** in the left sidebar.
   - Click **New query**.
   - Open the `SETUP.sql` file from the root of this project, copy all of its contents, paste it into the SQL Editor, and click **Run**.
   - You should see `Success. No rows returned`.
5. **Confirm email sign-in & redirect URLs:**
   - Go to **Authentication -> Providers** and verify **Email** is enabled (and **Confirm email** is turned on for production).
   - Go to **Authentication -> URL Configuration**.
   - Set **Site URL** to your deployed site URL (for example, `https://caseleaf-ai.vercel.app`).
   - Under **Redirect URLs**, add `https://caseleaf-ai.vercel.app/**` (and `http://localhost:3000/**` if you test locally).
   - Caseleaf AI uses your configured Site URL for email confirmation and password reset links.
6. **Find your 3 Supabase values:**
   - Go to **Project Settings -> API** (or **Data API** and **API Keys**).
   - Copy:
     1. **Project URL** -> `NEXT_PUBLIC_SUPABASE_URL`
     2. **Publishable key** (or `anon public` key on older projects) -> `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
     3. **Secret key** (or `service_role` key — keep private!) -> `SUPABASE_SECRET_KEY`

---

## 3. Step-by-step: Get your Gemini API key

1. Visit [aistudio.google.com/apikey](https://aistudio.google.com/apikey).
2. Click **Create API key** and copy it.
3. Never paste this key into code, GitHub, or chat. Store it only as `GEMINI_API_KEY` in your hosting environment variables (or a local `.env` file, which is ignored by Git).

---

## 4. Deploy to Vercel (one project)

> **Important stack note:** Because this starter workspace was provisioned on Vite + React + Express rather than Next.js App Router, Caseleaf AI is configured as **one Vercel project** using `vercel.json` (static Vite frontend + serverless API wrapper in `api/index.ts`). All existing workspace files are preserved. If you specifically want a Next.js `app/` directory later, see Section 8.

1. Push this folder to a **private** GitHub repository. Double-check that `.env` is **not** committed (`.gitignore` already blocks it).
2. Go to [vercel.com](https://vercel.com), click **Add New -> Project**, and import your repository.
3. Under **Environment Variables**, add **exactly these four variables in this order**:
   1. `NEXT_PUBLIC_SUPABASE_URL` *(public — safe for browser)*
   2. `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` *(public — safe for browser)*
   3. `SUPABASE_SECRET_KEY` *(server-only — never expose)*
   4. `GEMINI_API_KEY` *(server-only — never expose)*
4. Click **Deploy**.
5. After deployment finishes, copy your live `https://...vercel.app` address back into **Supabase -> Authentication -> URL Configuration -> Site URL**.
6. Open your site, create an account, confirm your email, open **Settings**, and click **Test connection** to verify Gemini.

---

## 5. Background jobs (resumable document processing)

Large documents are processed in **bounded, resumable batches** with up to 3 automatic retries so they do not time out on serverless platforms:

- When you upload a file, Caseleaf AI starts processing immediately and shows real progress (`Queued -> Extracting -> Indexing -> Ready`).
- If a job pauses or times out on a large file, click **Process next batch** in the **Knowledge base -> Background jobs** panel.
- Because `/api/jobs/tick` is strictly authenticated, `vercel.json` does not schedule an unauthenticated cron automatically. To run jobs on a schedule, either click **Process next batch** in the workspace, or configure a scheduled GitHub Action / external cron ping authenticated with `Authorization: Bearer <your user token>` (keeping that token in your runner's secrets, never in Git).

---

## 6. Quotas & limits to keep in mind

- **File size limit:** 25 MB per uploaded file (enforced in both the UI/server and Supabase Storage).
- **Supported formats:** PDF, scanned PDF, DOCX, TXT, Markdown, XLSX, CSV, PNG, JPG, WEBP, MP3, WAV, M4A, MP4, WEBM, pasted text, and permitted public web pages/sitemaps.
- **Gemini free tier:** The default model (`gemini-helium`) and embeddings (`gemini-embedding-2`) are suitable for getting started. If you see a `429` rate-limit message, wait a minute or choose `gemini-3.5-flash-lite` in **Settings**, or enable billing on your Google AI Studio key for higher throughput.
- **Supabase free tier:** Includes 500 MB database storage and 1 GB file storage. Inactive free projects pause after 7 days; open the Supabase dashboard to wake them.
- **Website refresh:** Only public `http://` and `https://` URLs are allowed. Private network addresses are blocked, and `robots.txt` rules are respected. Imported web pages stay **Pending approval** until you explicitly approve them.

---

## 7. Troubleshooting

| Problem | Likely cause | How to fix |
| --- | --- | --- |
| "Gemini is unavailable" | `GEMINI_API_KEY` is missing, invalid, or rate-limited | Check the variable in Vercel -> Settings -> Environment Variables, redeploy, and click **Test connection** in **Settings**. Meanwhile you can use **Local search**. |
| Confirmation email link opens a broken page | Supabase **Site URL** still points to `localhost` | Update **Authentication -> URL Configuration -> Site URL** in Supabase to your Vercel URL and re-send the email. |
| Upload says "Unsupported file type" or fails | File exceeds 25 MB or extension does not match allowed formats | Compress the file or split long PDFs before uploading. |
| Scanned PDF says "Needs review" | Low native text quality or unclear amounts/names | Open **Knowledge base -> Correct OCR** to review and edit flagged values, or ensure Gemini is connected for vision OCR. |
| Citations show "Exact coordinate precision is unavailable" | The source is plain text, DOCX, web snapshot, or a scan without bounding boxes | Caseleaf AI safely highlights the supporting quote inside the extracted page text instead of guessing coordinates. |
| "Run production build" locally | Testing before deploying | Run `npm install && npm run build && npm run lint`. No live keys are needed for the build. |

---

## 8. Running locally & running automated tests

```bash
npm install
npm run dev          # Starts on http://localhost:3000
npm run build        # Verifies production build (no live keys required)
npm run lint         # TypeScript check
npm test             # Runs automated simulated tests
```

### Note on Next.js App Router
This workspace was created on the Vite + React + Express template and preserves all original files. Every backend feature (auth verification, uploads, OCR/vision, hybrid retrieval, citation verification, SSRF-safe web import, jobs, and PDF/DOCX exports) is organized cleanly inside `server/lib/` and `server/routes/` so it runs seamlessly in `server.ts` locally and as a single Vercel project via `api/index.ts`. If you later decide to migrate to Next.js App Router (`app/api/**/route.ts`), you can reuse `server/lib/*`, `shared/types.ts`, `SETUP.sql`, and all `src/components/*` directly.
