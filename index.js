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

// Cloudinary Config
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

// Multer Storage for Cloudinary
const storage = CloudinaryStorage({
  cloudinary: cloudinary,
  folder: 'heralds_products',
  allowedFormats: ['jpg', 'png', 'jpeg', 'webp']
});
const upload = multer({ storage: storage });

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
  }
};

initDB();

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

    const { options, printConfig, includeBackView } = req.body || {};
    const validation = validateCustomizationPayload(options, printConfig);
    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: validation.errors.join(' ')
      });
    }

    const { options: sanitizedOptions, printConfig: sanitizedPrint } = validation.sanitized;

    const wantsBackFromPrint = sanitizedPrint.hasLogo && (
      sanitizedPrint.placements.includes('Back') ||
      sanitizedPrint.placements.includes('Both Front and Back')
    );
    const shouldGenerateBack = Boolean(includeBackView) || wantsBackFromPrint;

    const promptFront = buildGarmentPrompt(sanitizedOptions, sanitizedPrint, 'front');
    const promptBack = shouldGenerateBack
      ? buildGarmentPrompt(sanitizedOptions, sanitizedPrint, 'back')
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

// Custom Order (Internal save)
app.post('/api/custom-order', async (req, res) => {
  try {
    const { orderDetails, configuration, imageUrl, total } = req.body || {};
    if (!orderDetails || !orderDetails.name || !orderDetails.email || !orderDetails.phone || !orderDetails.address) {
      return res.status(400).json({ success: false, message: 'All fulfillment customer details are required.' });
    }
    // Avoid persisting oversized base64 images directly into the database text column
    const safeImageRef = typeof imageUrl === 'string' && !imageUrl.startsWith('data:') && imageUrl.length <= 1000
      ? imageUrl
      : null;

    await pool.query(
      'INSERT INTO orders (customer, config, image_url, total) VALUES ($1, $2, $3, $4)',
      [orderDetails, configuration || {}, safeImageRef, total || 5000]
    );
    res.status(200).json({ success: true, message: 'Order received' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- ADMIN API (PRODUCT & CATEGORY) ---

// Categories
app.post('/api/admin/categories', async (req, res) => {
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
app.post('/api/admin/products', async (req, res) => {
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
app.post('/api/admin/upload', upload.single('image'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: 'No file uploaded' });
    console.log('File Uploaded:', req.file);
    // In some versions it is .url, in some it is .path
    const imageUrl = req.file.path || req.file.url || req.file.secure_url;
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
