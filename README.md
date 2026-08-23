# Solar Doc Manager — Backend (Supabase Storage)

Shared API server for the Solar Doc Manager website and mobile app.

## Deploy on Render

- Runtime: Node
- Build command: `npm install`
- Start command: `npm start`

Set these Render Environment Variables:

- `SUPABASE_URL` = your Supabase Project URL
- `SUPABASE_SECRET_KEY` = your Supabase Secret key (server-side only)
- `SUPABASE_BUCKET` = `documents` (optional; defaults to `documents`)

The Supabase bucket should be **private**.

## Storage behavior

New document uploads are stored in:

`documents/<customerId>/<generated-file-name>`

The backend stores the Supabase storage path in `db.json` and returns 5-minute signed Supabase URLs in the document list, so View Document works directly in browsers/webviews without exposing the bucket publicly.

Delete operations remove the file from Supabase Storage before removing the document record.

The old local `data/uploads` folder is retained only for backwards compatibility with documents created before the Supabase migration.

## Important

Never put `SUPABASE_SECRET_KEY` in the website/mobile app or commit it to GitHub.
