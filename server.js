/**
 * Solar Doc Manager — shared backend (API only)
 * Pure Node.js (http, fs, crypto) — zero external dependencies.
 *
 * Both the mobile/staff app and the admin website talk to THIS one server,
 * so data (customers, stages, documents, timeline) is always in sync
 * between them, no matter where each front-end is hosted.
 *
 * Run:  node server.js
 * API base: http://localhost:3000/api/...
 *
 * Demo logins (seeded in data/db.json):
 *   Admin  -> mobile 9000000001 / password admin123
 *   Staff  -> mobile 9000000002 / password staff123
 */
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const url = require("url");
const { createClient } = require("@supabase/supabase-js");

const PORT = process.env.PORT || 3000;
const DB_PATH = path.join(__dirname, "data", "db.json");
const UPLOADS_DIR = path.join(__dirname, "data", "uploads");
const SUPABASE_URL = process.env.SUPABASE_URL || "";
const SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || "";
const SUPABASE_BUCKET = process.env.SUPABASE_BUCKET || "documents";
const supabase = SUPABASE_URL && SUPABASE_SECRET_KEY
  ? createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, { auth: { persistSession: false } })
  : null;

// Legacy local folder is kept only for backwards compatibility with old files.
// New uploads go to Supabase Storage so Render's ephemeral disk is not used.
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

function requireSupabase() {
  if (!supabase) {
    const err = new Error("Supabase Storage is not configured. Set SUPABASE_URL and SUPABASE_SECRET_KEY in Render Environment.");
    err.code = "SUPABASE_NOT_CONFIGURED";
    throw err;
  }
}

// ---------- tiny file-based "database" ----------
function readDB() {
  return JSON.parse(fs.readFileSync(DB_PATH, "utf8"));
}
function writeDB(db) {
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
}

// ---------- auth helpers ----------
function newToken() {
  return crypto.randomBytes(24).toString("hex");
}
function getUserFromReq(req, db) {
  const auth = req.headers["authorization"] || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  if (!token || !db.sessions[token]) return null;
  const userId = db.sessions[token];
  return db.users.find((u) => u.id === userId) || null;
}

// ---------- naive "AI" document classifier (fallback/suggestion only) ----------
// Right now this just guesses from the filename as a starting suggestion —
// the person uploading always picks/confirms the real type themselves.
// Swap this for a real OCR/vision API call later; nothing else needs to change,
// since the upload flow already treats this as a suggestion, not a final answer.
function classifyDocument(fileName) {
  const f = (fileName || "").toLowerCase();
  const rules = [
    [/aadhaar|aadhar/, "Aadhaar Card"],
    [/pan/, "PAN Card"],
    [/bill|light/, "Light Bill"],
    [/passbook|bank|cheque/, "Bank Document"],
    [/quot/, "Quotation"],
    [/rts/, "RTS Acknowledgement"],
    [/dcr/, "DCR Document"],
    [/panel|serial|module/, "Panel Number Plate"],
    [/install/, "Installation Photos"],
  ];
  for (const [re, label] of rules) {
    if (re.test(f)) return { type: label, confidence: 0.7 };
  }
  return { type: "Other", confidence: 0 };
}

// Standard document type list — used by both the app and website so the
// dropdown options stay identical everywhere.
const DOCUMENT_TYPES = [
  "Aadhaar Card", "PAN Card", "Light Bill", "Bank Document",
  "Quotation", "RTS Acknowledgement", "DCR Document",
  "Panel Number Plate", "Installation Photos", "Other",
];

// ---------- request body helpers ----------
function readJSONBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}
function send(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  });
  res.end(JSON.stringify(body));
}

// ---------- static file serving ----------
const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".svg": "image/svg+xml", ".pdf": "application/pdf",
};

// ---------- route handler ----------
async function handleApi(req, res, pathname, query) {
  const db = readDB();
  const method = req.method;

  // ---- auth ----
  if (pathname === "/api/login" && method === "POST") {
    const body = await readJSONBody(req);
    const user = db.users.find((u) => u.mobile === body.mobile && u.password === body.password);
    if (!user) return send(res, 401, { error: "Invalid mobile number or password" });
    const token = newToken();
    db.sessions[token] = user.id;
    writeDB(db);
    return send(res, 200, { token, user: { id: user.id, name: user.name, role: user.role } });
  }

  // Direct document URLs opened by a browser/webview cannot carry the
  // Authorization header. Handle document redirects BEFORE the normal API
  // auth gate. The redirect itself points to a short-lived Supabase signed URL.
  // IMPORTANT: this route is intentionally limited to files whose metadata is
  // already stored in our DB; the actual bucket remains private.
  if (pathname.startsWith("/api/uploads/") && method === "GET") {
    const fname = decodeURIComponent(pathname.replace("/api/uploads/", ""));
    const doc = db.documents.find((d) => d.fileName === fname);
    if (!doc) return send(res, 404, { error: "not found" });

    if (doc.storagePath && doc.storageBucket) {
      requireSupabase();
      const { data, error } = await supabase.storage
        .from(doc.storageBucket)
        .createSignedUrl(doc.storagePath, 300, {
          download: query.download ? (doc.originalName || doc.fileName) : undefined,
        });
      if (error || !data?.signedUrl) {
        console.error("Supabase signed URL failed:", error);
        return send(res, 502, { error: "Could not create document URL" });
      }
      res.writeHead(302, { Location: data.signedUrl, "Cache-Control": "no-store" });
      return res.end();
    }

    const fpath = path.join(UPLOADS_DIR, fname);
    if (!fpath.startsWith(UPLOADS_DIR) || !fs.existsSync(fpath)) return send(res, 404, { error: "not found" });
    const fileData = fs.readFileSync(fpath);
    const headers = { "Content-Type": doc.contentType || "application/octet-stream", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
    if (query.download) {
      const downloadName = doc.originalName || fname;
      headers["Content-Disposition"] = `attachment; filename="${downloadName.replace(/"/g, "")}"`;
    }
    res.writeHead(200, headers);
    return res.end(fileData);
  }

  // everything else below requires auth
  const me = getUserFromReq(req, db);
  if (!me) return send(res, 401, { error: "Not authenticated" });

  if (pathname === "/api/me" && method === "GET") {
    return send(res, 200, { id: me.id, name: me.name, role: me.role });
  }

  if (pathname === "/api/stages" && method === "GET") {
    return send(res, 200, db.stages);
  }

  // scope: staff only sees customers assigned to them
  function visibleCustomers() {
    return me.role === "admin" ? db.customers : db.customers.filter((c) => c.assignedTo === me.id);
  }

  if (pathname === "/api/stats" && method === "GET") {
    const cs = visibleCustomers();
    return send(res, 200, {
      total: cs.length,
      inProgress: cs.filter((c) => c.status === "in-progress").length,
      completed: cs.filter((c) => c.status === "completed").length,
      pending: cs.filter((c) => c.status === "pending").length,
      stageWiseCounts: db.stages.map((_, i) => cs.filter((c) => c.step === i + 1).length),
      actionRequired: cs.filter((c) => c.status === "rejected").length,
    });
  }

  if (pathname === "/api/document-types" && method === "GET") {
    return send(res, 200, DOCUMENT_TYPES);
  }

  if (pathname === "/api/customers" && method === "GET") {
    let cs = visibleCustomers();
    if (query.search) {
      const q = query.search.toLowerCase();
      cs = cs.filter((c) => c.name.toLowerCase().includes(q) || c.mobile.includes(q));
    }
    if (query.status) cs = cs.filter((c) => c.status === query.status);
    return send(res, 200, cs);
  }

  if (pathname === "/api/customers" && method === "POST") {
    // both admin and staff can register a new customer (from the app or the website)
    const body = await readJSONBody(req);
    if (!body.name || !body.mobile) return send(res, 400, { error: "Name and mobile are required" });
    const c = {
      id: "c" + (db.customers.length + 1) + "_" + crypto.randomBytes(3).toString("hex"),
      name: body.name, mobile: body.mobile, email: body.email || "", address: body.address || "",
      consumerNo: body.consumerNo || "", capacity: body.capacity || "",
      type: body.type === "Cash" ? "Cash" : "Loan",
      step: 1, status: "pending", remarks: "Customer registered",
      assignedTo: me.role === "admin" ? (body.assignedTo || me.id) : me.id,
      createdAt: new Date().toISOString().slice(0, 10),
    };
    db.customers.push(c);
    db.timeline.push({ id: "t" + Date.now(), customerId: c.id, title: "Customer Registered", at: new Date().toLocaleString(), by: me.id });
    writeDB(db);
    return send(res, 201, c);
  }

  const custMatch = pathname.match(/^\/api\/customers\/([^/]+)(\/(stage|documents|timeline))?$/);
  if (custMatch) {
    const custId = custMatch[1];
    const sub = custMatch[3];
    const cust = db.customers.find((c) => c.id === custId);
    if (!cust) return send(res, 404, { error: "Customer not found" });
    if (me.role !== "admin" && cust.assignedTo !== me.id) return send(res, 403, { error: "Not assigned to you" });

    if (!sub && method === "GET") return send(res, 200, cust);

    if (!sub && method === "PUT") {
      const body = await readJSONBody(req);
      ["name", "mobile", "email", "address", "consumerNo", "capacity"].forEach((k) => {
        if (typeof body[k] === "string") cust[k] = body[k];
      });
      if (body.type === "Cash" || body.type === "Loan") cust.type = body.type;
      writeDB(db);
      return send(res, 200, cust);
    }

    // Customer deletion is intentionally admin-only because it is irreversible.
    // Remove all associated files from private Supabase Storage first, then
    // remove the customer, documents and timeline records from the database.
    if (!sub && method === "DELETE") {
      if (me.role !== "admin") return send(res, 403, { error: "Admin access required" });

      const customerDocs = db.documents.filter((d) => d.customerId === custId);
      const byBucket = {};
      for (const d of customerDocs) {
        if (d.storagePath && d.storageBucket) {
          if (!byBucket[d.storageBucket]) byBucket[d.storageBucket] = [];
          byBucket[d.storageBucket].push(d.storagePath);
        } else if (d.fileName) {
          const fpath = path.join(UPLOADS_DIR, d.fileName);
          if (fpath.startsWith(UPLOADS_DIR) && fs.existsSync(fpath)) {
            try { fs.unlinkSync(fpath); } catch (e) { console.error("Legacy file delete failed:", e); }
          }
        }
      }

      requireSupabase();
      for (const [bucket, paths] of Object.entries(byBucket)) {
        const { error } = await supabase.storage.from(bucket).remove(paths);
        if (error) {
          console.error("Supabase customer file delete failed:", error);
          return send(res, 502, { error: "Customer documents could not be deleted", detail: error.message });
        }
      }

      db.documents = db.documents.filter((d) => d.customerId !== custId);
      db.timeline = db.timeline.filter((t) => t.customerId !== custId);
      db.customers = db.customers.filter((c) => c.id !== custId);
      writeDB(db);
      return send(res, 200, { deleted: true, customerId: custId, documentsDeleted: customerDocs.length });
    }

    if (sub === "stage" && method === "PUT") {
      const body = await readJSONBody(req);
      if (body.step) cust.step = Math.max(1, Math.min(10, Number(body.step)));
      if (body.status) cust.status = body.status;
      if (typeof body.remarks === "string") cust.remarks = body.remarks;
      db.timeline.push({
        id: "t" + Date.now(), customerId: cust.id,
        title: `Stage updated → ${db.stages[cust.step - 1]} (${cust.status})`,
        at: new Date().toLocaleString(), by: me.id,
      });
      writeDB(db);
      return send(res, 200, cust);
    }

    if (sub === "documents" && method === "GET") {
      const docs = [];
      for (const d of db.documents.filter((d) => d.customerId === custId)) {
        let fileUrl = `/api/uploads/${encodeURIComponent(d.fileName)}`;

        // The browser/app cannot add the Authorization header when it opens
        // a normal file URL. For private Supabase Storage, give the frontend
        // a short-lived signed URL instead. This keeps the bucket private while
        // allowing "View Document" to open directly in a browser/webview.
        if (d.storagePath && d.storageBucket) {
          requireSupabase();
          const { data, error } = await supabase.storage
            .from(d.storageBucket)
            .createSignedUrl(d.storagePath, 300);

          if (error || !data?.signedUrl) {
            console.error("Supabase signed URL failed:", error);
            return send(res, 502, {
              error: "Could not create document URL",
              detail: error?.message || "Signed URL missing",
            });
          }
          fileUrl = data.signedUrl;
        }

        docs.push({ ...d, fileUrl });
      }
      return send(res, 200, docs);
    }

    if (sub === "documents" && method === "POST") {
      const body = await readJSONBody(req); // { fileName, base64, type? }
      if (!body.fileName || !body.base64) return send(res, 400, { error: "fileName and base64 required" });
      const guess = classifyDocument(body.fileName);
      // the uploader's chosen type always wins — the classifier is only a fallback suggestion
      const type = body.type && body.type.trim() ? body.type.trim() : guess.type;
      requireSupabase();
      const safeOriginalName = path.basename(String(body.fileName)).replace(/[^a-zA-Z0-9._-]/g, "_");
      const savedName = `${custId}_${Date.now()}_${safeOriginalName}`;
      const storagePath = `${custId}/${savedName}`;
      const fileBuffer = Buffer.from(body.base64, "base64");
      const contentType = typeof body.mimeType === "string" && body.mimeType.trim()
        ? body.mimeType.trim()
        : "application/octet-stream";

      const { error: uploadError } = await supabase.storage
        .from(SUPABASE_BUCKET)
        .upload(storagePath, fileBuffer, {
          contentType,
          upsert: false,
        });

      if (uploadError) {
        console.error("Supabase upload failed:", uploadError);
        return send(res, 502, { error: "Document upload failed", detail: uploadError.message });
      }

      const doc = {
        id: "d" + Date.now(), customerId: custId, type,
        fileName: savedName, originalName: body.fileName,
        storagePath, storageBucket: SUPABASE_BUCKET, contentType,
        status: "Uploaded", uploadedAt: new Date().toISOString().slice(0, 10), uploadedBy: me.id,
      };
      db.documents.push(doc);
      db.timeline.push({ id: "t" + Date.now(), customerId: custId, title: `Document uploaded: ${type}`, at: new Date().toLocaleString(), by: me.id });
      writeDB(db);
      return send(res, 201, doc);
    }

    if (sub === "timeline" && method === "GET") {
      const items = db.timeline.filter((t) => t.customerId === custId).sort((a, b) => (a.id < b.id ? 1 : -1));
      return send(res, 200, items);
    }
  }

  // rename / re-tag an existing document, or delete it
  const docMatch = pathname.match(/^\/api\/documents\/([^/]+)$/);
  if (docMatch) {
    const doc = db.documents.find((d) => d.id === docMatch[1]);
    if (!doc) return send(res, 404, { error: "Document not found" });
    const cust = db.customers.find((c) => c.id === doc.customerId);
    if (cust && me.role !== "admin" && cust.assignedTo !== me.id) return send(res, 403, { error: "Not assigned to you" });

    if (method === "PUT") {
      const body = await readJSONBody(req);
      if (typeof body.type === "string" && body.type.trim()) doc.type = body.type.trim();
      writeDB(db);
      return send(res, 200, doc);
    }
    if (method === "DELETE") {
      if (doc.storagePath && doc.storageBucket) {
        requireSupabase();
        const { error: deleteError } = await supabase.storage
          .from(doc.storageBucket)
          .remove([doc.storagePath]);
        if (deleteError) {
          console.error("Supabase delete failed:", deleteError);
          return send(res, 502, { error: "Document delete failed", detail: deleteError.message });
        }
      } else {
        // Backwards compatibility for documents created before Supabase migration.
        const fpath = path.join(UPLOADS_DIR, doc.fileName);
        if (fs.existsSync(fpath)) fs.unlinkSync(fpath);
      }
      db.documents = db.documents.filter((d) => d.id !== doc.id);
      writeDB(db);
      return send(res, 200, { deleted: true });
    }
  }


  return send(res, 404, { error: "Unknown endpoint" });
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = parsed.pathname;

  // CORS preflight
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    });
    return res.end();
  }

  try {
    if (pathname.startsWith("/api/")) {
      await handleApi(req, res, pathname, parsed.query);
    } else if (pathname === "/" || pathname === "/health") {
      send(res, 200, { status: "ok", service: "Solar Doc Manager backend", note: "This server only serves /api/... — deploy the mobile-app and website packages separately and point them at this URL." });
    } else {
      send(res, 404, { error: "Not found — this server only serves /api/... endpoints" });
    }
  } catch (err) {
    console.error(err);
    send(res, 500, { error: "Server error", detail: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`Solar Doc Manager backend running → http://localhost:${PORT}/api/...`);
  console.log(`Point your mobile-app and website config.js at this URL.`);
});
