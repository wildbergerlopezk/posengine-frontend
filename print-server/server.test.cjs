const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPrintServer, printFile } = require('./server.js');

async function startServer(options = {}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'posengine-print-test-'));
  const printedPaths = [];
  const { server, authToken } = createPrintServer({
    tempDir,
    authToken: 'secret-print-token',
    printFile: async (filePath) => {
      printedPaths.push(filePath);
      assert.equal(fs.existsSync(filePath), true);
      if (options.failPrint) {
        throw new Error('Printer offline');
      }
    },
    ...options,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    authToken,
    tempDir,
    printedPaths,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

async function run() {
  // 1. CORS rejection for unauthorized origin
  {
    const ctx = await startServer();
    try {
      const res = await fetch(`${ctx.baseUrl}/status`, {
        headers: { Origin: 'https://evil.example.com' },
      });
      assert.equal(res.status, 403);
      assert.equal(res.headers.get('access-control-allow-origin'), null);

      const allowed = await fetch(`${ctx.baseUrl}/status`, {
        headers: { Origin: 'http://localhost:3000' },
      });
      assert.equal(allowed.status, 200);
      assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://localhost:3000');
    } finally {
      await ctx.close();
    }
  }

  // 2. Authentication enforcement on POST /print
  {
    const ctx = await startServer();
    try {
      const unauth = await fetch(`${ctx.baseUrl}/print`, {
        method: 'POST',
        body: Buffer.from('%PDF-1.7\ncontent'),
      });
      assert.equal(unauth.status, 401);
      assert.equal(ctx.printedPaths.length, 0);
    } finally {
      await ctx.close();
    }
  }

  // 3. Rejects non-PDF payload
  {
    const ctx = await startServer();
    try {
      const res = await fetch(`${ctx.baseUrl}/print`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ctx.authToken}` },
        body: Buffer.from('not a pdf payload'),
      });
      assert.equal(res.status, 400);
      assert.equal(ctx.printedPaths.length, 0);
    } finally {
      await ctx.close();
    }
  }

  // 4. Enforces max body size limit (413)
  {
    const ctx = await startServer({ maxBodyBytes: 64 });
    try {
      const res = await fetch(`${ctx.baseUrl}/print`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ctx.authToken}` },
        body: Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(128, 0x41)]),
      });
      assert.equal(res.status, 413);
      assert.equal(ctx.printedPaths.length, 0);
    } finally {
      await ctx.close();
    }
  }

  // 5. Prints valid multipart PDF and cleans up temp file in finally (both success and failure)
  {
    const ctx = await startServer();
    try {
      const form = new FormData();
      form.append('file', new Blob(['%PDF-1.7\nhello world\n'], { type: 'application/pdf' }), 'ticket.pdf');
      const res = await fetch(`${ctx.baseUrl}/print`, {
        method: 'POST',
        headers: { 'X-Print-Token': ctx.authToken },
        body: form,
      });
      assert.equal(res.status, 200);
      assert.equal(ctx.printedPaths.length, 1);
      assert.equal(fs.existsSync(ctx.printedPaths[0]), false, 'temp file must be deleted after print');
    } finally {
      await ctx.close();
    }
  }

  {
    const ctx = await startServer({ failPrint: true });
    try {
      const res = await fetch(`${ctx.baseUrl}/print`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ctx.authToken}` },
        body: Buffer.from('%PDF-1.7\nfail test'),
      });
      assert.equal(res.status, 500);
      assert.equal(ctx.printedPaths.length, 1);
      assert.equal(fs.existsSync(ctx.printedPaths[0]), false, 'temp file must be deleted even on print failure');
    } finally {
      await ctx.close();
    }
  }

  // 6. Uses execFile with argv array (no shell interpolation)
  {
    let captured;
    await printFile('/tmp/weird; rm -rf / ;.pdf', (cmd, args, opts, cb) => {
      captured = { cmd, args, opts };
      cb(null, 'ok');
    });
    assert.ok(Array.isArray(captured.args));
    assert.equal(captured.args[captured.args.length - 1], '/tmp/weird; rm -rf / ;.pdf');
  }

  console.log('PRINT_SERVER_TESTS_PASSED 6/6');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
