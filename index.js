const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const nodemailer = require('nodemailer');

dotenv.config();

const app = express();
const port = process.env.PORT || 5000;

console.log('--- SYSTEM CHECK ---');
console.log('OpenAI Key Loaded:', process.env.OPENAI_API_KEY ? 'YES (Starts with ' + process.env.OPENAI_API_KEY.substring(0, 7) + '...)' : 'NO');
console.log('--------------------');

app.use(cors());
// Increased limit carefully to accept base64 image strings
app.use(express.json({ limit: '10mb' }));

const { Pool } = require('pg');
const cloudinary = require('cloudinary');
const multer = require('multer');
const CloudinaryStorage = require('multer-storage-cloudinary');
const { verifyAdminCredentials, issueAdminToken, requireAdmin } = require('./utils/adminAuth');

// Cloudinary Config
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});
if (cloudinary.v2) {
  cloudinary.v2.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET
  });
}

function normalizeCloudinaryUrl(url) {
  if (typeof url !== 'string') return url;
  return url.trim().replace(/^http:\/\/res\.cloudinary\.com\//i, 'https://res.cloudinary.com/');
}

// Multer Storage for Cloudinary (Products)
const storage = CloudinaryStorage({
  cloudinary: cloudinary,
  folder: 'heralds_products',
  allowedFormats: ['jpg', 'png', 'jpeg', 'webp']
});
const upload = multer({
  storage: storage,
  limits: { fileSize: 5 * 1024 * 1024 }
});

// Multer Storage for Cloudinary (Print Designs - PNG/JPG/JPEG/WEBP, max 5MB, multi-upload supported)
const printStorage = CloudinaryStorage({
  cloudinary: cloudinary,
  folder: 'heralds_prints',
  allowedFormats: ['jpg', 'png', 'jpeg', 'webp']
});
const ALLOWED_PRINT_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);
const printUpload = multer({
  storage: printStorage,
  limits: { fileSize: 5 * 1024 * 1024, files: 10 },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_PRINT_MIMES.has(file.mimetype)) {
      return cb(new Error('Invalid file type. Only PNG, JPG, JPEG, and WEBP images are allowed.'));
    }
    return cb(null, true);
  }
});

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false
  }
});

// --- DATABASE INITIALIZATION ---
const initDB = async () => {
  console.log('Connecting to PostgreSQL...');
  try {
    // Create Categories Table
    console.log('Ensuring Categories table...');
    await pool.query(`
      CREATE TABLE IF NOT EXISTS categories (
        name TEXT PRIMARY KEY
      )
    `);

    // Create Products Table
    console.log('Ensuring Products table...');
    await pool.query(`
      CREATE TABLE IF NOT EXISTS products (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        price INTEGER NOT NULL,
        category TEXT REFERENCES categories(name),
        styles TEXT[],
        description TEXT,
        images TEXT[],
        customizable BOOLEAN DEFAULT false,
        is_new BOOLEAN DEFAULT false,
        is_trending BOOLEAN DEFAULT false
      )
    `);

    try {
      await pool.query('ALTER TABLE products ADD COLUMN colors JSONB DEFAULT \'[]\'::jsonb');
      console.log('Added colors column to products table.');
    } catch (err) {
      // Column might already exist
    }

    // Create Orders Table
    console.log('Ensuring Orders table...');
    await pool.query(`
      CREATE TABLE IF NOT EXISTS orders (
        id SERIAL PRIMARY KEY,
        customer JSONB NOT NULL,
        config JSONB,
        image_url TEXT,
        total INTEGER,
        status TEXT DEFAULT 'Pending',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Extend Orders Table safely for print tracking & dual views
    await pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS print_id INTEGER');
    await pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS print_name TEXT');
    await pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS print_image_url TEXT');
    await pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS back_image_url TEXT');
    await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS order_source TEXT DEFAULT 'Custom Studio'");

    // Create Print Designs Table
    console.log('Ensuring Print Designs table...');
    await pool.query(`
      CREATE TABLE IF NOT EXISTS print_designs (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT DEFAULT '',
        image_url TEXT NOT NULL,
        is_active BOOLEAN DEFAULT true,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Seed Categories if empty
    const catCheck = await pool.query('SELECT count(*) FROM categories');
    if (parseInt(catCheck.rows[0].count) === 0) {
      console.log('Seeding categories...');
      const initialCats = ['Shirts', 'T-Shirts', 'Hoodies', 'Pants', 'Shorts'];
      for (const cat of initialCats) {
        await pool.query('INSERT INTO categories (name) VALUES ($1)', [cat]);
      }
    }

    // Seed Products if empty
    const prodCheck = await pool.query('SELECT count(*) FROM products');
    if (parseInt(prodCheck.rows[0].count) === 0) {
      console.log('Seeding initial product...');
      const initialProd = {
        name: 'Premium Oxford Button-Down',
        price: 4500,
        category: 'Shirts',
        styles: ['Smart Casual', 'Minimal Style'],
        description: 'A timeless staple for the modern wardrobe. Made from high-quality Oxford cotton.',
        images: ['https://cdn.pixabay.com/photo/2017/10/11/14/32/blur-2841225_1280.jpg'],
        customizable: true,
        is_new: false,
        is_trending: true
      };
      await pool.query(
        'INSERT INTO products (name, price, category, styles, description, images, customizable, is_new, is_trending, colors) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
        [initialProd.name, initialProd.price, initialProd.category, initialProd.styles, initialProd.description, initialProd.images, initialProd.customizable, initialProd.is_new, initialProd.is_trending, JSON.stringify([])]
      );
    }

    console.log('Database initialized successfully.');
  } catch (err) {
    console.error('Database Init ERROR:', err.message);
    throw err;
  }
};

let dbReadyPromise = null;
function ensureDbReady() {
  if (!dbReadyPromise) {
    dbReadyPromise = initDB().catch((err) => {
      dbReadyPromise = null;
      throw err;
    });
  }
  return dbReadyPromise;
}

ensureDbReady().catch(() => {});

app.use('/api', async (req, res, next) => {
  try {
    await ensureDbReady();
    return next();
  } catch (err) {
    return res.status(503).json({ success: false, message: 'Database initialization failed: ' + err.message });
  }
});

app.get('/api/products', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM products ORDER BY id DESC');

    const formatted = result.rows.map(p => ({
      ...p,
      images: Array.isArray(p.images) ? p.images : (p.images ? [p.images] : []),
      styles: Array.isArray(p.styles) ? p.styles : (p.styles ? [p.styles] : []),
      colors: p.colors || [],
      isNew: p.is_new,
      isTrending: p.is_trending
    }));
    res.json(formatted);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/categories', async (req, res) => {
  try {
    const result = await pool.query('SELECT name FROM categories ORDER BY name');
    res.json(result.rows.map(r => r.name));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const axios = require('axios');
const { validateCustomizationPayload, buildGarmentPrompt } = require('./utils/promptBuilder');

// Sliding-window in-memory rate limiter for expensive AI generation requests
const aiRateLimitStore = new Map();
const AI_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const AI_MAX_REQUESTS_PER_WINDOW = 10;
const AI_COOLDOWN_MS = 3000;

function checkAiRateLimit(req) {
  const forwarded = req.headers['x-forwarded-for'];
  const ip = (typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : req.ip) || 'unknown';
  const now = Date.now();

  const existing = aiRateLimitStore.get(ip) || [];
  const recent = existing.filter(ts => now - ts < AI_WINDOW_MS);

  if (recent.length > 0 && now - recent[recent.length - 1] < AI_COOLDOWN_MS) {
    return { allowed: false, retryAfterSec: Math.ceil((AI_COOLDOWN_MS - (now - recent[recent.length - 1])) / 1000), reason: 'Please wait a few seconds before generating another preview.' };
  }

  if (recent.length >= AI_MAX_REQUESTS_PER_WINDOW) {
    const oldest = recent[0];
    const retryAfterSec = Math.max(1, Math.ceil((AI_WINDOW_MS - (now - oldest)) / 1000));
    return { allowed: false, retryAfterSec, reason: 'Generation limit reached. Please try again in a few minutes.' };
  }

  recent.push(now);
  aiRateLimitStore.set(ip, recent);
  return { allowed: true, remaining: AI_MAX_REQUESTS_PER_WINDOW - recent.length };
}

function detectImageMime(base64Str) {
  const buf = Buffer.from(base64Str, 'base64');
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) {
    return 'image/png';
  }
  return 'image/jpeg';
}

async function generateFluxImage(accountId, apiToken, prompt) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/black-forest-labs/flux-1-schnell`;
  const response = await axios.post(
    url,
    { prompt, steps: 4 },
    {
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json'
      },
      timeout: 30000
    }
  );

  const data = response.data;
  if (!data || !data.success || !data.result || !data.result.image) {
    const cfErr = Array.isArray(data?.errors) && data.errors.length > 0
      ? data.errors.map(e => e.message || JSON.stringify(e)).join('; ')
      : 'Unexpected response from Cloudflare Workers AI.';
    throw new Error(cfErr);
  }

  const base64Image = data.result.image;
  const mime = detectImageMime(base64Image);
  return `data:${mime};base64,${base64Image}`;
}

function formatPrintRow(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    imageUrl: normalizeCloudinaryUrl(row.image_url),
    isActive: row.is_active !== false,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function formatOrderRow(row) {
  return {
    id: row.id,
    customer: row.customer || {},
    config: row.config || {},
    imageUrl: normalizeCloudinaryUrl(row.image_url || ''),
    backImageUrl: normalizeCloudinaryUrl(row.back_image_url || ''),
    printId: row.print_id || null,
    printName: row.print_name || '',
    printImageUrl: normalizeCloudinaryUrl(row.print_image_url || ''),
    orderSource: row.order_source || 'Custom Studio',
    total: row.total,
    status: row.status || 'Pending',
    createdAt: row.created_at
  };
}

async function uploadDataUriToCloudinary(dataUri, folder = 'heralds_custom_designs') {
  const uploader = (cloudinary.v2 && cloudinary.v2.uploader) || cloudinary.uploader;
  if (!uploader || typeof uploader.upload !== 'function') {
    throw new Error('Cloudinary uploader is unavailable.');
  }
  const result = await uploader.upload(dataUri, {
    folder,
    resource_type: 'image'
  });
  return normalizeCloudinaryUrl(result.secure_url || result.url);
}

// Public: List active print designs for customers
app.get('/api/prints', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM print_designs WHERE is_active = true ORDER BY id DESC'
    );
    res.json(result.rows.map(formatPrintRow));
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// AI Image Generation Endpoint (Cloudflare Workers AI - FLUX.1-schnell)
app.post('/api/generate-shirt', async (req, res) => {
  try {
    const rate = checkAiRateLimit(req);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      return res.status(429).json({
        success: false,
        code: 'RATE_LIMITED',
        message: rate.reason
      });
    }

    const ACCOUNT_ID = (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
    const API_TOKEN = (process.env.CLOUDFLARE_API_TOKEN || '').trim();

    const isInvalidConfig = !ACCOUNT_ID || !API_TOKEN ||
      ACCOUNT_ID.includes('aselak30') ||
      API_TOKEN === '12345678';

    if (isInvalidConfig) {
      return res.status(503).json({
        success: false,
        code: 'AI_CONFIG_MISSING',
        message: 'AI image generation is not configured on the server. Please configure valid Cloudflare Workers AI credentials.'
      });
    }

    const { options, printConfig, includeBackView, selectedPrintId, selectedPrint: bodySelectedPrint } = req.body || {};

    // Look up active selected print from PostgreSQL if selectedPrintId is given
    let resolvedPrint = bodySelectedPrint || null;
    if (selectedPrintId) {
      const printRes = await pool.query(
        'SELECT * FROM print_designs WHERE id = $1 AND is_active = true',
        [Number(selectedPrintId)]
      );
      if (printRes.rows.length === 0) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_PRINT',
          message: 'The selected print design is no longer active or does not exist.'
        });
      }
      resolvedPrint = formatPrintRow(printRes.rows[0]);
    }

    const validation = validateCustomizationPayload(options, printConfig, resolvedPrint);
    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: validation.errors.join(' ')
      });
    }

    const { options: sanitizedOptions, printConfig: sanitizedPrint, selectedPrint } = validation.sanitized;

    const wantsBackFromPrint = (sanitizedPrint.hasArtwork || sanitizedPrint.hasLogo || Boolean(selectedPrint)) && (
      sanitizedPrint.placements.includes('Back') ||
      sanitizedPrint.placements.includes('Both Front and Back')
    );
    const shouldGenerateBack = Boolean(includeBackView) || wantsBackFromPrint;

    const promptFront = buildGarmentPrompt(sanitizedOptions, sanitizedPrint, 'front', selectedPrint);
    const promptBack = shouldGenerateBack
      ? buildGarmentPrompt(sanitizedOptions, sanitizedPrint, 'back', selectedPrint)
      : null;

    let frontImage = null;
    let backImage = null;
    let backGenerationError = null;

    if (shouldGenerateBack) {
      const [frontResult, backResult] = await Promise.allSettled([
        generateFluxImage(ACCOUNT_ID, API_TOKEN, promptFront),
        generateFluxImage(ACCOUNT_ID, API_TOKEN, promptBack)
      ]);

      if (frontResult.status === 'fulfilled') {
        frontImage = frontResult.value;
      } else {
        throw frontResult.reason;
      }

      if (backResult.status === 'fulfilled') {
        backImage = backResult.value;
      } else {
        backGenerationError = backResult.reason?.message || 'Back view could not be generated.';
      }
    } else {
      frontImage = await generateFluxImage(ACCOUNT_ID, API_TOKEN, promptFront);
    }

    return res.status(200).json({
      success: true,
      frontImage,
      backImage,
      backGenerationError,
      viewMode: backImage ? 'front-and-back' : 'front-only',
      promptFront,
      promptBack,
      selectedPrint: resolvedPrint,
      remainingRequests: rate.remaining
    });
  } catch (err) {
    const isTimeout = err.code === 'ECONNABORTED' || (err.message || '').toLowerCase().includes('timeout');
    const status = isTimeout ? 504 : (err.response?.status === 401 || err.response?.status === 403 ? 502 : 500);
    let errMsg = err.message || 'AI image generation failed.';

    if (err.response && err.response.data) {
      if (typeof err.response.data === 'object' && Array.isArray(err.response.data.errors) && err.response.data.errors.length > 0) {
        errMsg = err.response.data.errors.map(e => e.message).join('; ');
      } else if (Buffer.isBuffer(err.response.data)) {
        errMsg = err.response.data.toString('utf8');
      }
    }

    console.error('AI Generation Error:', errMsg);
    return res.status(status).json({
      success: false,
      code: isTimeout ? 'AI_TIMEOUT' : 'AI_GENERATION_FAILED',
      message: isTimeout
        ? 'The AI image generation request timed out. Please try again.'
        : `AI generation failed: ${errMsg}`
    });
  }
});

// Persist Generated / Composited Design Image to Cloudinary (for WhatsApp & Order History)
const PREVIEW_DATA_URI_RE = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/;
const previewUploadRateStore = new Map();

function checkPreviewUploadLimit(req) {
  const forwarded = req.headers['x-forwarded-for'];
  const ip = (typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : req.ip) || 'unknown';
  const now = Date.now();
  const recent = (previewUploadRateStore.get(ip) || []).filter(ts => now - ts < 10 * 60 * 1000);
  if (recent.length >= 25) return false;
  recent.push(now);
  previewUploadRateStore.set(ip, recent);
  return true;
}

app.post('/api/custom-designs/upload-preview', async (req, res) => {
  try {
    if (!checkPreviewUploadLimit(req)) {
      return res.status(429).json({ success: false, message: 'Too many preview saves. Please wait a few minutes.' });
    }
    const { imageData } = req.body || {};
    if (typeof imageData !== 'string') {
      return res.status(400).json({ success: false, message: 'Missing imageData string.' });
    }
    const match = imageData.match(PREVIEW_DATA_URI_RE);
    if (!match) {
      return res.status(400).json({ success: false, message: 'Invalid image format. Expected PNG, JPEG, or WEBP data URI.' });
    }
    const estimatedBytes = Math.ceil((match[2].length * 3) / 4);
    if (estimatedBytes > 6 * 1024 * 1024) {
      return res.status(400).json({ success: false, message: 'Generated image exceeds 6 MB upload limit.' });
    }

    const persistentUrl = await uploadDataUriToCloudinary(imageData, 'heralds_custom_designs');
    return res.status(200).json({ success: true, url: persistentUrl });
  } catch (err) {
    console.error('Preview Upload Error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to store generated design preview.' });
  }
});

// Custom Order (Extended for WhatsApp & Form Orders with Persistent Design URL & Print Tracking)
app.post('/api/custom-order', async (req, res) => {
  try {
    const {
      orderDetails,
      configuration,
      imageUrl,
      backImageUrl,
      printId,
      printName,
      printImageUrl,
      orderSource,
      total
    } = req.body || {};

    const source = orderSource === 'WhatsApp Custom Order' ? 'WhatsApp Custom Order' : 'Custom Studio';
    const customerPayload = orderDetails && typeof orderDetails === 'object' ? orderDetails : {};

    if (source !== 'WhatsApp Custom Order') {
      if (!customerPayload.name || !customerPayload.email || !customerPayload.phone || !customerPayload.address) {
        return res.status(400).json({ success: false, message: 'All fulfillment customer details are required.' });
      }
    }

    const safeFrontUrl = typeof imageUrl === 'string' && /^https?:\/\//i.test(imageUrl) && imageUrl.length <= 1000
      ? normalizeCloudinaryUrl(imageUrl)
      : null;
    const safeBackUrl = typeof backImageUrl === 'string' && /^https?:\/\//i.test(backImageUrl) && backImageUrl.length <= 1000
      ? normalizeCloudinaryUrl(backImageUrl)
      : null;
    const safePrintImg = typeof printImageUrl === 'string' && /^https?:\/\//i.test(printImageUrl) && printImageUrl.length <= 1000
      ? normalizeCloudinaryUrl(printImageUrl)
      : null;

    const inserted = await pool.query(
      `INSERT INTO orders (customer, config, image_url, back_image_url, print_id, print_name, print_image_url, order_source, total)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [
        customerPayload,
        configuration || {},
        safeFrontUrl,
        safeBackUrl,
        printId ? Number(printId) : null,
        printName ? String(printName).slice(0, 160) : null,
        safePrintImg,
        source,
        total || 5000
      ]
    );

    const savedOrder = formatOrderRow(inserted.rows[0]);
    res.status(200).json({
      success: true,
      message: 'Order received',
      orderId: savedOrder.id,
      order: savedOrder
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- ADMIN AUTH & PROTECTED MANAGEMENT API ---

app.post('/api/admin/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!verifyAdminCredentials(username, password)) {
    return res.status(401).json({ success: false, message: 'Invalid Credentials' });
  }
  const { token, expiresInMs } = issueAdminToken(username);
  return res.status(200).json({ success: true, token, expiresInMs });
});

// Admin: Print Designs Management
app.get('/api/admin/prints', requireAdmin, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM print_designs ORDER BY id DESC');
    res.json({ success: true, prints: result.rows.map(formatPrintRow) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/admin/prints/upload', requireAdmin, (req, res) => {
  printUpload.array('images', 10)(req, res, (err) => {
    if (err) {
      return res.status(400).json({ success: false, message: err.message || 'Print upload failed.' });
    }
    const files = Array.isArray(req.files) ? req.files : [];
    if (files.length === 0) {
      return res.status(400).json({ success: false, message: 'Please select at least one PNG, JPG, JPEG, or WEBP file.' });
    }
    const uploaded = files.map(f => ({
      originalName: f.originalname,
      url: normalizeCloudinaryUrl(f.path || f.url || f.secure_url)
    }));
    return res.status(200).json({ success: true, files: uploaded });
  });
});

app.post('/api/admin/prints', requireAdmin, async (req, res) => {
  try {
    const items = Array.isArray(req.body?.prints)
      ? req.body.prints
      : [req.body];

    if (items.length === 0) {
      return res.status(400).json({ success: false, message: 'No print design data provided.' });
    }

    for (const item of items) {
      const name = String(item?.name || '').trim().slice(0, 120);
      const description = String(item?.description || '').trim().slice(0, 500);
      const imageUrl = normalizeCloudinaryUrl(item?.imageUrl || '');
      const isActive = item?.isActive !== false;

      if (!name || !/^https?:\/\//i.test(imageUrl)) {
        return res.status(400).json({ success: false, message: 'Each print design requires a valid name and uploaded image URL.' });
      }

      await pool.query(
        'INSERT INTO print_designs (name, description, image_url, is_active) VALUES ($1, $2, $3, $4)',
        [name, description, imageUrl, isActive]
      );
    }

    const result = await pool.query('SELECT * FROM print_designs ORDER BY id DESC');
    res.status(200).json({ success: true, prints: result.rows.map(formatPrintRow) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.put('/api/admin/prints/:id', requireAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      return res.status(400).json({ success: false, message: 'Invalid print ID.' });
    }

    const name = String(req.body?.name || '').trim().slice(0, 120);
    const description = String(req.body?.description || '').trim().slice(0, 500);
    const imageUrl = normalizeCloudinaryUrl(req.body?.imageUrl || '');
    const isActive = req.body?.isActive !== false;

    if (!name || !/^https?:\/\//i.test(imageUrl)) {
      return res.status(400).json({ success: false, message: 'Print name and valid image URL are required.' });
    }

    await pool.query(
      'UPDATE print_designs SET name=$1, description=$2, image_url=$3, is_active=$4, updated_at=CURRENT_TIMESTAMP WHERE id=$5',
      [name, description, imageUrl, isActive, id]
    );

    const result = await pool.query('SELECT * FROM print_designs ORDER BY id DESC');
    res.status(200).json({ success: true, prints: result.rows.map(formatPrintRow) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.patch('/api/admin/prints/:id/status', requireAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      return res.status(400).json({ success: false, message: 'Invalid print ID.' });
    }

    const isActive = Boolean(req.body?.isActive);
    await pool.query(
      'UPDATE print_designs SET is_active=$1, updated_at=CURRENT_TIMESTAMP WHERE id=$2',
      [isActive, id]
    );

    const result = await pool.query('SELECT * FROM print_designs ORDER BY id DESC');
    res.status(200).json({ success: true, prints: result.rows.map(formatPrintRow) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.delete('/api/admin/prints/:id', requireAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      return res.status(400).json({ success: false, message: 'Invalid print ID.' });
    }

    await pool.query('DELETE FROM print_designs WHERE id = $1', [id]);
    const result = await pool.query('SELECT * FROM print_designs ORDER BY id DESC');
    res.status(200).json({ success: true, prints: result.rows.map(formatPrintRow) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Admin: Orders Management
app.get('/api/admin/orders', requireAdmin, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM orders ORDER BY id DESC');
    res.json({ success: true, orders: result.rows.map(formatOrderRow) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

const VALID_ORDER_STATUSES = ['Pending', 'Confirmed', 'In Production', 'Shipped', 'Delivered', 'Cancelled'];

app.patch('/api/admin/orders/:id/status', requireAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const status = String(req.body?.status || '').trim();
    if (!Number.isInteger(id) || !VALID_ORDER_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid order ID or status.' });
    }

    await pool.query('UPDATE orders SET status=$1 WHERE id=$2', [status, id]);
    const result = await pool.query('SELECT * FROM orders ORDER BY id DESC');
    res.json({ success: true, orders: result.rows.map(formatOrderRow) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Categories
app.post('/api/admin/categories', requireAdmin, async (req, res) => {
  const { category, action } = req.body;
  try {
    if (action === 'add') {
      await pool.query('INSERT INTO categories (name) VALUES ($1) ON CONFLICT DO NOTHING', [category]);
    } else {
      await pool.query('DELETE FROM categories WHERE name = $1', [category]);
    }
    const result = await pool.query('SELECT name FROM categories ORDER BY name');
    res.json({ success: true, categories: result.rows.map(r => r.name) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Products
app.post('/api/admin/products', requireAdmin, async (req, res) => {
  const { action, product } = req.body;
  try {
    if (action === 'add') {
      await pool.query(
        'INSERT INTO products (name, price, category, styles, description, images, customizable, is_new, is_trending, colors) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
        [product.name, product.price, product.category, product.styles, product.description, product.images, product.customizable, product.isNew, product.isTrending, JSON.stringify(product.colors || [])]
      );
    } else if (action === 'edit') {
      await pool.query(
        'UPDATE products SET name=$1, price=$2, category=$3, styles=$4, description=$5, images=$6, customizable=$7, is_new=$8, is_trending=$9, colors=$10 WHERE id=$11',
        [product.name, product.price, product.category, product.styles, product.description, product.images, product.customizable, product.isNew, product.isTrending, JSON.stringify(product.colors || []), product.id]
      );
    } else if (action === 'delete') {
      await pool.query('DELETE FROM products WHERE id = $1', [product.id]);
    }

    const result = await pool.query('SELECT * FROM products ORDER BY id DESC');
    const formatted = result.rows.map(p => ({
      ...p,
      isNew: p.is_new,
      isTrending: p.is_trending
    }));
    res.json({ success: true, products: formatted });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Upload Endpoint
app.post('/api/admin/upload', requireAdmin, upload.single('image'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: 'No file uploaded' });
    const imageUrl = normalizeCloudinaryUrl(req.file.path || req.file.url || req.file.secure_url);
    res.json({ success: true, url: imageUrl });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/', (req, res) => {
  res.send('Heralds Clothing API is running on PostgreSQL.');
});

if (process.env.NODE_ENV !== 'production') {
  app.listen(port, () => {
    console.log(`Server is running on port: ${port}`);
  });
}

module.exports = app;
