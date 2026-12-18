const crypto = require('crypto');

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

function getSecret() {
  return (
    process.env.ADMIN_TOKEN_SECRET ||
    process.env.CLOUDINARY_API_SECRET ||
    'heralds-admin-fallback-secret-change-in-prod'
  );
}

function getAdminCredentials() {
  return {
    username: process.env.ADMIN_USERNAME || 'admin',
    password: process.env.ADMIN_PASSWORD || 'heralds123'
  };
}

function verifyAdminCredentials(username, password) {
  const expected = getAdminCredentials();
  return username === expected.username && password === expected.password;
}

function issueAdminToken(username) {
  const payload = {
    sub: username,
    role: 'admin',
    exp: Date.now() + TOKEN_TTL_MS
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSecret())
    .update(encoded)
    .digest('base64url');
  return { token: `${encoded}.${sig}`, expiresInMs: TOKEN_TTL_MS };
}

function verifyAdminToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSecret())
    .update(encoded)
    .digest('base64url');

  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload || payload.role !== 'admin' || Date.now() > payload.exp) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function requireAdmin(req, res, next) {
  const auth = req.headers.authorization || '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  const token = match ? match[1].trim() : null;
  const session = verifyAdminToken(token);
  if (!session) {
    return res.status(401).json({
      success: false,
      code: 'ADMIN_UNAUTHORIZED',
      message: 'Admin authentication required. Please log in again.'
    });
  }
  req.admin = session;
  return next();
}

module.exports = {
  verifyAdminCredentials,
  issueAdminToken,
  verifyAdminToken,
  requireAdmin
};
