# Solar Doc Manager — Backend (deploy this ONE, shared by both)

This is the shared API server. **Deploy only this once** — both the mobile
app and the admin website will talk to it, which is what keeps their data
in sync (an update on the website shows up in the app, and vice versa).

## Run locally
```
node server.js
```
Runs on **http://localhost:3000** by default. It only serves `/api/...`
endpoints — there's no visual page here, that's normal.

## Deploy it live
Any Node hosting works — no external database, no `npm install` needed:
- **Render** (free tier): New → Web Service → connect this folder → Start
  command `node server.js`
- **Railway**: New Project → Deploy from folder → same start command
- Any VPS: `node server.js` (use `pm2` or similar to keep it running)

Once deployed you'll get a URL like `https://solar-doc-backend.onrender.com`.
**Copy that URL** — you'll paste it into both the mobile-app and website
packages' `config.js` files.

## Demo logins (seeded in data/db.json)
| Role  | Mobile      | Password  |
|-------|-------------|-----------|
| Admin | 9000000001  | admin123  |
| Staff | 9000000002  | staff123  |

## Data storage
`data/db.json` is a simple file-based database — customers, documents,
timeline, users. `data/uploads/` holds uploaded document files. On most
free hosts (Render free tier, etc.) the filesystem resets on redeploy —
for anything beyond testing, swap this for a real database (the data
shapes already match a MongoDB-style schema, so it's a drop-in swap of
`readDB()`/`writeDB()`).

## Note on document types
The "AI document classifier" (`classifyDocument()` in server.js) is a
filename-keyword matcher, not a real OCR/vision call — there was no
internet available while building this to wire up a real OCR API. Swap
that one function for Google Vision / AWS Textract / an LLM vision API
when you're ready; everything downstream (routing to the right customer,
confidence threshold, manual-confirm fallback) already works around it.
