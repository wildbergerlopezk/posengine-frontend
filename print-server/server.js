const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const DEFAULT_PORT = Number(process.env.PRINT_SERVER_PORT) || 3009;
const DEFAULT_HOST = process.env.PRINT_SERVER_HOST || '127.0.0.1';
const MAX_BODY_BYTES = 10 * 1024 * 1024; // 10 MB
const PRINT_TIMEOUT_MS = 30_000;
const PDF_MAGIC = Buffer.from('%PDF-', 'ascii');
const LOCAL_ORIGIN_PATTERN = /^(?:https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?|tauri:\/\/localhost|https:\/\/tauri\.localhost)$/;

function parseConfiguredOrigins(raw = process.env.PRINT_SERVER_ALLOWED_ORIGINS || '') {
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry && entry !== '*');
}

function isAllowedOrigin(origin, configuredOrigins = parseConfiguredOrigins()) {
  if (!origin) return true;
  if (LOCAL_ORIGIN_PATTERN.test(origin)) return true;
  return configuredOrigins.includes(origin);
}

function constantTimeEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function extractAuthToken(req) {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const customHeader = req.headers['x-print-token'];
  if (typeof customHeader === 'string') {
    return customHeader.trim();
  }
  return '';
}

function isPdfBuffer(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= PDF_MAGIC.length && buffer.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC);
}

function extractPdfBuffer(bodyBuffer, contentType = '') {
  const boundaryMatch = typeof contentType === 'string' ? contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i) : null;
  if (!boundaryMatch) {
    return bodyBuffer;
  }

  const boundaryValue = boundaryMatch[1] || boundaryMatch[2];
  const boundaryMarker = Buffer.from(`--${boundaryValue}`, 'latin1');
  const headerSeparator = Buffer.from('\r\n\r\n', 'latin1');

  let offset = 0;
  while (offset < bodyBuffer.length) {
    const start = bodyBuffer.indexOf(boundaryMarker, offset);
    if (start === -1) break;
    const partStart = start + boundaryMarker.length;
    if (bodyBuffer.subarray(partStart, partStart + 2).toString('latin1') === '--') {
      break;
    }
    const nextBoundary = bodyBuffer.indexOf(boundaryMarker, partStart);
    if (nextBoundary === -1) break;

    const part = bodyBuffer.subarray(partStart, nextBoundary);
    const headerEnd = part.indexOf(headerSeparator);
    if (headerEnd !== -1) {
      const headers = part.subarray(0, headerEnd).toString('latin1').toLowerCase();
      if (headers.includes('application/pdf') || headers.includes('filename=')) {
        let dataEnd = part.length;
        if (dataEnd >= 2 && part[dataEnd - 2] === 0x0d && part[dataEnd - 1] === 0x0a) {
          dataEnd -= 2;
        }
        return part.subarray(headerEnd + headerSeparator.length, dataEnd);
      }
    }
    offset = nextBoundary;
  }

  return Buffer.alloc(0);
}

function printFile(filePath, execFileImpl = execFile) {
  return new Promise((resolve, reject) => {
    const isWindows = process.platform === 'win32';
    const command = isWindows ? 'powershell.exe' : 'lp';
    const args = isWindows
      ? ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process -FilePath $args[0] -Verb Print -Wait', '--', filePath]
      : ['--', filePath];

    execFileImpl(command, args, { timeout: PRINT_TIMEOUT_MS, windowsHide: true }, (error, stdout) => {
      if (error) {
        return reject(error);
      }
      resolve(stdout || '');
    });
  });
}

function readRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        settled = true;
        const err = new Error('Payload too large');
        err.statusCode = 413;
        req.resume();
        reject(err);
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, totalBytes));
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function createPrintServer(options = {}) {
  const configuredOrigins = options.allowedOrigins ?? parseConfiguredOrigins();
  const maxBodyBytes = options.maxBodyBytes ?? MAX_BODY_BYTES;
  const tempDir = options.tempDir ?? path.join(__dirname, 'temp');
  const printFn = options.printFile ?? printFile;
  const allowUnauthenticated =
    options.allowUnauthenticated ?? process.env.PRINT_SERVER_ALLOW_UNAUTHENTICATED === 'true';
  const authToken =
    options.authToken !== undefined
      ? options.authToken
      : allowUnauthenticated
        ? null
        : process.env.PRINT_SERVER_TOKEN || crypto.randomBytes(24).toString('hex');

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (origin) {
      if (!isAllowedOrigin(origin, configuredOrigins)) {
        sendJson(res, 403, { success: false, error: 'Origen no permitido.' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }

    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Print-Token');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const requestPath = (req.url || '').split('?')[0];

    if (req.method === 'GET' && requestPath === '/status') {
      sendJson(res, 200, {
        status: 'running',
        platform: process.platform,
        authRequired: Boolean(authToken),
      });
      return;
    }

    if (req.method === 'POST' && requestPath === '/print') {
      if (authToken) {
        const provided = extractAuthToken(req);
        if (!constantTimeEquals(provided, authToken)) {
          sendJson(res, 401, { success: false, error: 'Token de impresión inválido o ausente.' });
          return;
        }
      }

      let tempFilePath = null;
      try {
        const rawBody = await readRequestBody(req, maxBodyBytes);
        const fileBuffer = extractPdfBuffer(rawBody, req.headers['content-type'] || '');

        if (!isPdfBuffer(fileBuffer)) {
          sendJson(res, 400, { success: false, error: 'El archivo enviado no es un PDF válido (%PDF-).' });
          return;
        }

        await fs.promises.mkdir(tempDir, { recursive: true, mode: 0o700 });
        tempFilePath = path.join(tempDir, `print_${crypto.randomUUID()}.pdf`);
        await fs.promises.writeFile(tempFilePath, fileBuffer, { mode: 0o600 });

        await printFn(tempFilePath);
        sendJson(res, 200, { success: true, message: 'Impresión enviada correctamente' });
      } catch (err) {
        if (err && err.statusCode === 413) {
          sendJson(res, 413, { success: false, error: 'El archivo PDF supera el límite máximo permitido (10 MB).' });
          return;
        }
        sendJson(res, 500, { success: false, error: 'Error procesando la impresión.' });
      } finally {
        if (tempFilePath) {
          await fs.promises.unlink(tempFilePath).catch(() => undefined);
        }
      }
      return;
    }

    sendJson(res, 404, { success: false, error: 'Ruta no encontrada.' });
  });

  return { server, authToken };
}

if (require.main === module) {
  const { server, authToken } = createPrintServer();
  server.listen(DEFAULT_PORT, DEFAULT_HOST, () => {
    console.log('=================================================');
    console.log('Servidor de Impresión Local de PosEngine iniciado');
    console.log(`Dirección: http://${DEFAULT_HOST}:${DEFAULT_PORT}`);
    console.log(`Plataforma detectada: ${process.platform}`);
    if (authToken && !process.env.PRINT_SERVER_TOKEN) {
      console.log('PRINT_SERVER_TOKEN generado automáticamente para esta sesión.');
    }
    console.log('=================================================');
  });
}

module.exports = {
  createPrintServer,
  isAllowedOrigin,
  extractPdfBuffer,
  isPdfBuffer,
  printFile,
  MAX_BODY_BYTES,
};
